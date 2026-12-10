// @vitest-environment jsdom
// Question routes, the page-wide question claims and the relay that keeps one form across two
// transcripts of one view. The panel's
// question rendering is Helm's (`helm/test/questions.test.tsx`).
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { describe, expect, test, vi } from "vitest";
import type { BottomFollower } from "../src/follow-bottom";
import { decodeOperationResult } from "../../server-operation/src/index";
import {
  createQuestionChannel,
  QuestionClosedError,
  type QuestionChannel,
} from "../src/program-question";
import type { HelmChoicesQuestion, HelmQuestion } from "../src/protocol";
import {
  applicationPlacesQuestion,
  applicationShowsQuestions,
  claimApplicationQuestions,
  claimQuestionForms,
  createQuestionRelay,
  QuestionCard,
  QuestionRelayContext,
  QuestionsContext,
  REVEAL_TOP_PX,
  revealScrollTop,
  type QuestionRelay,
} from "../src/questions";
import { TranscriptScrollContext } from "../src/transcript-window";

test("question gateway carries Date values with the ordinary codec and reports stale copies", async () => {
  const requests: { url: string; init: RequestInit }[] = [];
  const channel = createQuestionChannel({
    clientId: () => "client",
    fetch: async (url, init) => {
      requests.push({ url, init });
      return Response.json(
        requests.length === 1
          ? { ok: true }
          : { ok: false, closed: true, diagnostic: { code: "KST_QUESTION_CLOSED" } },
        { status: requests.length === 1 ? 200 : 409 },
      );
    },
  });
  const date = new Date("2026-10-08T14:30:00Z");
  expect(await channel.submit("q1", "mount1", date)).toEqual({ ok: true });
  const body = JSON.parse(requests[0]!.init.body as string);
  expect(decodeOperationResult(body.encodedValue)).toMatchObject({ ok: true, value: date });
  expect(new Headers(requests[0]!.init.headers).get("x-karst-project-client")).toBe("client");
  await expect(channel.submit("q1", "mount2", date)).rejects.toBeInstanceOf(QuestionClosedError);
});

test("claims rank an application claim (only the questions it covers) before transcripts before page hosts", () => {
  const host = claimQuestionForms("chat-1", "host");
  const transcript = claimQuestionForms("chat-1", "transcript");
  const application = claimApplicationQuestions("chat-1");
  const shown = (questionId: string) => [
    application.first(questionId),
    transcript.first(questionId),
    host.first(questionId),
  ];
  expect(shown("q1")).toEqual([false, true, false]);
  application.cover("q1");
  expect(shown("q1")).toEqual([true, false, false]);
  expect(applicationPlacesQuestion("chat-1", "q1")).toBe(true);
  // Another question of the conversation stays with the transcript, then the host.
  expect(shown("q2")).toEqual([false, true, false]);
  transcript.release();
  expect(shown("q2")).toEqual([false, false, true]);
  application.release();
  application.cover("q2");
  expect(shown("q1")).toEqual([false, false, true]);
  expect(applicationShowsQuestions("chat-1")).toBe(true);
  host.release();
  expect(applicationShowsQuestions("chat-1")).toBe(false);
});

describe("a relay between two transcripts of one view (Helm's panel log and dock card)", () => {
  const OPEN: HelmChoicesQuestion = {
    kind: "choices",
    questionId: "q1",
    toolCallId: "ask1",
    sessionId: "s1",
    questions: [
      { question: "Which direction?", options: [{ label: "Warm" }, { label: "Minimal" }] },
    ],
    placement: "chat",
  };
  const channel: QuestionChannel = {
    submit: async () => ({ ok: true }),
    cancel: async () => {},
    fail: async () => {},
    skip: async () => {},
  };
  const [open] = createSignal<readonly HelmQuestion[]>([OPEN]);
  const view = (part: QuestionRelay | null) => (
    <QuestionsContext value={{ open, applicationAccess: true, channel }}>
      <QuestionRelayContext value={part}>
        <QuestionCard toolCallId="ask1" />
      </QuestionRelayContext>
    </QuestionsContext>
  );
  const minimal = (root: ParentNode) =>
    [...root.querySelectorAll<HTMLInputElement>("input")].find(
      (input) => input.value === "Minimal",
    );

  test("the form mounts once and moves with its state while the guest shows forms", () => {
    const [guestShows, setGuestShows] = createSignal(false);
    const relay = createQuestionRelay([guestShows]);
    const guest = relay.guests[0]!;
    const panel = document.createElement("div");
    const card = document.createElement("div");
    document.body.append(panel, card);
    try {
      render(() => view(relay.owner), panel);
      const disposeCard = render(() => view(guest), card);
      flush();
      expect(document.querySelectorAll("[data-question='q1']")).toHaveLength(1);
      const form = panel.querySelector("[data-question='q1']")!;
      expect(form).not.toBeNull();
      minimal(panel)!.click();
      flush();
      expect(minimal(panel)!.checked).toBe(true);

      // The card opens: the same element, its pick kept, shows there and only there.
      setGuestShows(true);
      flush();
      expect(card.querySelector("[data-question='q1']")).toBe(form);
      expect(panel.querySelector("[data-question='q1']")).toBeNull();
      expect(minimal(card)!.checked).toBe(true);

      // The card collapses: back in the panel, unchanged.
      setGuestShows(false);
      flush();
      expect(panel.querySelector("[data-question='q1']")).toBe(form);
      expect(card.querySelector("[data-question='q1']")).toBeNull();
      expect(minimal(panel)!.checked).toBe(true);

      // The card unmounts while it shows the form (Studio's Chat tab opens): back in the panel.
      setGuestShows(true);
      flush();
      expect(card.querySelector("[data-question='q1']")).toBe(form);
      disposeCard();
      flush();
      expect(panel.querySelector("[data-question='q1']")).toBe(form);
      expect(minimal(panel)!.checked).toBe(true);
      expect(document.querySelectorAll("[data-question='q1']")).toHaveLength(1);
    } finally {
      document.body.replaceChildren();
    }
  });

  test("without a relay a transcript renders its forms in place", () => {
    const host = document.createElement("div");
    document.body.append(host);
    try {
      render(() => view(null), host);
      flush();
      expect(host.querySelector("[data-question='q1']")).not.toBeNull();
    } finally {
      document.body.replaceChildren();
    }
  });
});

describe("a card the replay answers (locked)", () => {
  const OPEN: HelmChoicesQuestion = {
    kind: "choices",
    questionId: "q1",
    toolCallId: "ask1",
    sessionId: "s1",
    questions: [{ question: "Which direction?", options: [{ label: "Warm" }] }],
    placement: "chat",
  };
  const channel: QuestionChannel = {
    submit: async () => ({ ok: true }),
    cancel: async () => {},
    fail: async () => {},
    skip: async () => {},
  };

  test("puts the card's top below the top fade, never above the scroller's start", () => {
    // The card 400 px into a scroller at 100 px, scrolled 250 px: 250 + 300 - 56.
    expect(revealScrollTop(400, 100, 250)).toBe(250 + 300 - REVEAL_TOP_PX);
    expect(revealScrollTop(110, 100, 0)).toBe(0);
  });

  test("releases the hold where it is when the replay stops answering it", async () => {
    const scroller = document.createElement("div");
    scroller.scrollTo = vi.fn() as typeof scroller.scrollTo;
    document.body.append(scroller);
    const unhold = vi.fn();
    const follower = {
      element: () => scroller,
      release: vi.fn(),
      pin: vi.fn(),
      hold: vi.fn(() => unhold),
    } as unknown as BottomFollower;
    const [open, setOpen] = createSignal<readonly HelmQuestion[]>([OPEN]);
    const [locked, setLocked] = createSignal(true);
    try {
      render(
        () => (
          <TranscriptScrollContext value={follower}>
            <QuestionsContext
              value={{ open, applicationAccess: true, channel, locked: () => locked() }}
            >
              <QuestionCard toolCallId="ask1" />
            </QuestionsContext>
          </TranscriptScrollContext>
        ),
        scroller,
      );
      flush();
      expect(follower.hold).toHaveBeenCalledTimes(1);
      // The replay stopped: the person answers the card, which the log no longer holds.
      setLocked(false);
      flush();
      expect(unhold).toHaveBeenCalledTimes(1);
      expect(follower.pin).not.toHaveBeenCalled();
      setOpen([]);
      flush();
      expect(follower.pin).toHaveBeenCalledTimes(1);
    } finally {
      document.body.replaceChildren();
    }
  });

  test("stops following and scrolls to it as it opens, and follows again once it closes", async () => {
    const scroller = document.createElement("div");
    const scrollTo = vi.fn();
    const unhold = vi.fn();
    scroller.scrollTo = scrollTo as typeof scroller.scrollTo;
    document.body.append(scroller);
    const follower = {
      element: () => scroller,
      release: vi.fn(),
      pin: vi.fn(),
      hold: vi.fn(() => unhold),
    } as unknown as BottomFollower;
    const [open, setOpen] = createSignal<readonly HelmQuestion[]>([OPEN]);
    try {
      // Under the dev build a cleanup registered in a ref throws (`CLEANUP_IN_FORBIDDEN_SCOPE`).
      render(
        () => (
          <TranscriptScrollContext value={follower}>
            <QuestionsContext
              value={{ open, applicationAccess: true, channel, locked: () => true }}
            >
              <QuestionCard toolCallId="ask1" />
            </QuestionsContext>
          </TranscriptScrollContext>
        ),
        scroller,
      );
      flush();
      expect(scroller.querySelector("[data-question-card='q1']")).not.toBeNull();
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
      expect(follower.release).toHaveBeenCalledTimes(1);
      expect(scrollTo).toHaveBeenCalledTimes(1);
      expect(follower.pin).not.toHaveBeenCalled();
      expect(unhold).not.toHaveBeenCalled();
      setOpen([]);
      flush();
      expect(follower.pin).toHaveBeenCalledTimes(1);
      // Held from the open to the close: no scroll near the bottom resumed following meanwhile.
      expect(follower.hold).toHaveBeenCalledTimes(1);
      expect(unhold).toHaveBeenCalledTimes(1);
    } finally {
      document.body.replaceChildren();
    }
  });
});
