import type { HelmChoicesQuestion } from "@karst/chat/protocol";
import { expect, test } from "vitest";
import { createAgentAttachmentRegistry } from "../src/attachment.js";
import { createAuthoringEvents } from "../src/authoring-events.js";
import { createHelmMirror } from "../src/helm-mirror.js";
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";

const HEAD = Object.freeze({ sessionId: "s", walEpoch: "e", seq: 1, projectId: "p" });

const question = (questionId: string, sessionId: string): HelmChoicesQuestion => ({
  kind: "choices",
  questionId,
  toolCallId: `call-${questionId}`,
  sessionId,
  questions: [],
  placement: "chat",
});

test("Helm's copy follows each posted question and catalog value in post order", () => {
  const events = createAuthoringEvents((error) => {
    throw error;
  });
  const mirror = createHelmMirror(events);

  const a = question("q-a", "chat-a");
  const b = question("q-b", "chat-a");
  const opened = (q: HelmChoicesQuestion) =>
    events.post({
      kind: "program-question",
      change: { question: q, ownerUserId: null, action: { type: "question-opened", question: q } },
    });
  const resolved = (q: HelmChoicesQuestion) =>
    events.post({
      kind: "program-question",
      change: {
        question: q,
        ownerUserId: null,
        action: { type: "question-resolved", questionId: q.questionId, placement: q.placement },
      },
    });
  opened(a);
  opened(b);
  expect(mirror.openQuestions("chat-a")).toEqual([a, b]);
  expect(mirror.openQuestions("chat-b")).toEqual([]);
  resolved(a);
  expect(mirror.openQuestions("chat-a")).toEqual([b]);
  resolved(b);
  expect(mirror.openQuestions("chat-a")).toEqual([]);

  expect(() => mirror.catalogValues()).toThrow(/before the session authorities open/);
  events.post({ kind: "catalog-values", values: STATIC_SESSION_CATALOG_VALUES_V1 });
  expect(mirror.catalogValues()).toBe(STATIC_SESSION_CATALOG_VALUES_V1);
  events.post({ kind: "catalog-values", values: null });
  expect(() => mirror.catalogValues()).toThrow(/before the session authorities open/);
});

test("Helm's copy of the attachment registry equals it after every change, through a structured clone", async () => {
  const events = createAuthoringEvents((error) => {
    throw error;
  });
  const mirror = createHelmMirror(events);
  let posts = 0;
  // A clone per post, as a message port carries it: the copy holds no registry object.
  const registry = createAgentAttachmentRegistry("/tmp/agent.sock", (attachments) => {
    posts += 1;
    events.post({ kind: "agent-attachments", attachments: structuredClone(attachments) });
  });
  const idOf = (live: { readonly attachmentId: string } | null) => live?.attachmentId ?? null;
  /** The copy equals the registry, and exactly `changes` posts arrived since the last check. */
  let seen = 0;
  const equal = (changes: number) => {
    expect(posts - seen).toBe(changes);
    seen = posts;
    expect(mirror.heldAttachmentIds()).toEqual(registry.attachmentIds);
    expect(mirror.liveAttachment()).toBe(idOf(registry.live));
    for (const id of [...registry.attachmentIds, "paa1_absent"])
      expect(mirror.liveAttachment(id)).toBe(idOf(registry.get(id)));
  };
  equal(0);

  const a = registry.attach(HEAD);
  equal(1);
  const b = registry.attach(HEAD);
  equal(1);
  // A consume changes nothing the copy holds: no post.
  const boundA = registry.consume(a.credential);
  equal(0);
  // Socket loss: the grant leaves the live list and stays held until its terminal detach.
  expect(await registry.release(boundA.incarnation)).toBe(true);
  equal(1);
  expect(mirror.liveAttachment(a.attachmentId)).toBeNull();
  expect(mirror.heldAttachmentIds()).toEqual([b.attachmentId, a.attachmentId]);
  expect(await registry.detach(a)).toBe(true);
  equal(1);
  expect(registry.rollback(b)).toBe(true);
  equal(1);
  expect(registry.rollback(b)).toBe(false);
  equal(0);

  const c = registry.attach(HEAD);
  registry.consume(c.credential);
  expect(await registry.detach(c)).toBe(true);
  equal(2);
  // A detach that loses the drain to a socket loss: the release retires the grant (one post), then
  // the detach takes its tombstone (one more).
  const e = registry.attach(HEAD);
  const boundE = registry.consume(e.credential);
  expect(registry.beginWork(boundE)).toBe(true);
  const releasing = registry.release(boundE.incarnation);
  const detaching = registry.detach(e);
  equal(1);
  registry.endWork(boundE);
  expect(await Promise.all([releasing, detaching])).toEqual([true, true]);
  equal(2);
  expect(mirror.heldAttachmentIds()).toEqual([]);
  const d = registry.consume(registry.attach(HEAD).credential);
  expect(await registry.release(d.incarnation)).toBe(true);
  registry.attach(HEAD);
  registry.attach(HEAD);
  equal(4);
  // Close: each live grant retires, then the socket-retired ones go.
  await registry.drainAndClear();
  equal(3);
  expect(mirror.heldAttachmentIds()).toEqual([]);
  expect(mirror.liveAttachment()).toBeNull();
  registry.clear();
  equal(0);
});

test("a registry clear empties Helm's copy", () => {
  const events = createAuthoringEvents((error) => {
    throw error;
  });
  const mirror = createHelmMirror(events);
  const registry = createAgentAttachmentRegistry("/tmp/agent.sock", (attachments) =>
    events.post({ kind: "agent-attachments", attachments: structuredClone(attachments) }),
  );
  registry.attach(HEAD);
  registry.attach(HEAD);
  expect(mirror.heldAttachmentIds()).toHaveLength(2);
  registry.clear();
  expect(mirror.heldAttachmentIds()).toEqual([]);
  expect(mirror.liveAttachment()).toBeNull();
});

test("Helm's copy of the program links is unknown until the first post, then the last posted set", () => {
  const events = createAuthoringEvents((error) => {
    throw error;
  });
  const mirror = createHelmMirror(events);
  expect(mirror.programLinks()).toBeUndefined();
  events.post({ kind: "program-links", links: [] });
  expect(mirror.programLinks()).toEqual([]);
  const minted = { programId: "orders", sessionId: "chat-1" };
  events.post({ kind: "program-links", links: [minted] });
  expect(mirror.programLinks()).toEqual([minted]);
  // The link gains its path once Pi saved the conversation.
  const saved = { ...minted, path: "/p/.karst/conversations/chat-1.jsonl" };
  events.post({ kind: "program-links", links: [saved] });
  expect(mirror.programLinks()).toEqual([saved]);
});
