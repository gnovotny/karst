// The app request registry (`app-requests.ts`): pure state on an explicit clock. Each case steps
// it and reads the effects: the actions published into a conversation and the calls answered.
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PageContextToolResultV1 } from "@karst/atlas";
import type { AppRequestResultV1, AppRequestV1 } from "@karst/authoring-surface/app-tools-contract";
import type { HelmAppCursorV1 } from "@karst/chat/protocol";

import {
  APP_OBSERVATIONS_KEPT,
  APP_REPLACEMENT_WAIT_MS,
  APP_REQUEST_DEADLINE_MS,
  APP_STEP_DEADLINE_MS,
  AppRequests,
  appSenderOf,
  driveAppRequests,
  keptAppObservations,
  ownAppSenderV1,
  type AppRequestActionV1,
  type AppRequestEffect,
  type AppSenderV1,
} from "../src/app-requests.js";
import { DocumentCarrierTable } from "../src/gateway/carriers.js";

const A = "conversation-a";
const B = "conversation-b";
const X = "pbc1_x";
const Y = "pbc1_y";
const Z = "pbc1_z";
const TAB = "tab-1";
const OBSERVE: AppRequestV1 = {
  kind: "observe",
  intent: "Open the profile settings",
  route: "/settings?tab=profile",
};
const ACT: AppRequestV1 = {
  kind: "act",
  intent: "Rename the profile to Ada",
  snapshotId: "page_1",
  steps: [{ kind: "fill", t: 3, text: "Ada" }, { kind: "click", t: 7 }, { kind: "back" }],
};
const PAGE: PageContextToolResultV1 = {
  snapshotId: "page_observed",
  route: "/settings?tab=profile",
  title: "Settings",
  components: [],
  text: [],
};
const VISIBLE = { visibility: "visible", release: "current", page: PAGE } as const;

/**
 * A registry over page sets and cursors a case sets, and the gateway's carrier record it reads.
 * `opened` and `ended` are a carrier of a document that reached Helm: the gateway writes its
 * record, then tells the registry. A case writes `carriers` alone for a document that had not.
 */
function registry() {
  const pages = new Map<string, Set<string>>();
  const cursors = new Map<string, HelmAppCursorV1>();
  const carriers = new DocumentCarrierTable();
  const requests = new AppRequests({
    pages: (conversationId) => pages.get(conversationId) ?? new Set(),
    cursor: (conversationId) => cursors.get(conversationId),
    carriers,
  });
  return {
    requests,
    cursors,
    carriers,
    opened(clientId: string, tabId: string | undefined, now: number) {
      carriers.opened(clientId, tabId);
      return requests.carrierOpened(clientId, now);
    },
    ended: (clientId: string, now: number) =>
      carriers.ended(clientId) ? requests.carrierEnded(clientId, now) : [],
    /** The conversation's counted pages become exactly `clients`; the registry is not told. */
    count: (conversationId: string, ...clients: string[]) =>
      void pages.set(conversationId, new Set(clients)),
  };
}

/** A registry with document X of tab TAB connected and a counted page of A and B. */
function connected() {
  const h = registry();
  h.opened(X, TAB, 0);
  h.count(A, X);
  h.count(B, X);
  return h;
}

/** A sender; `null` for a document that named no tab. */
const sender = (clientId = X, tabId: string | null = TAB): AppSenderV1 =>
  appSenderOf(clientId, tabId ?? undefined, {});
/** A call; `null` for a turn with no sender. */
const call = (
  requestId: string,
  conversationId = A,
  request: AppRequestV1 = OBSERVE,
  from: AppSenderV1 | null = sender(),
) => ({ requestId, conversationId, request, sender: from ?? undefined });

/** Each effect in one line: what opened for whom, what closed why, what a call was answered. */
function told(effects: readonly AppRequestEffect[] | undefined): string[] | undefined {
  return effects?.map((effect) => {
    if (effect.kind === "answer") {
      const { result } = effect;
      return result.outcome === "ok"
        ? `${effect.requestId} answers ${result.ended}`
        : `${effect.requestId} refuses ${result.diagnostics[0].repair.params.reason}`;
    }
    const { action } = effect;
    return action.type === "app-request-opened"
      ? `${action.request.requestId} opens in ${action.request.clientId} as ${action.request.kind}`
      : `${action.requestId} closes ${action.reason}`;
  });
}
const answerOf = (effects: readonly AppRequestEffect[] | undefined) =>
  effects?.flatMap((effect) => (effect.kind === "answer" ? [effect.result] : []))[0];
const openedOf = (effects: readonly AppRequestEffect[]) =>
  effects.flatMap((effect) =>
    effect.kind === "publish" && effect.action.type === "app-request-opened"
      ? [effect.action.request]
      : [],
  )[0];

describe("opening a request", () => {
  it("opens in the sender's document with the call's intent, the route and the newest served cursor", () => {
    const h = connected();
    h.cursors.set(A, { epoch: "epoch-1", seq: 7 });
    const effects = h.requests.ask(call("r1"), 0);
    expect(effects).toEqual([
      {
        kind: "publish",
        conversationId: A,
        action: {
          type: "app-request-opened",
          request: {
            requestId: "r1",
            clientId: X,
            kind: "observe",
            intent: "Open the profile settings",
            route: "/settings?tab=profile",
            cursor: { epoch: "epoch-1", seq: 7 },
          },
        },
      },
    ]);
    // A turn with no save has no serving row: the request names no cursor, and no route when
    // none was asked. An act names its kind.
    const bare = connected();
    expect(
      openedOf(bare.requests.ask(call("r2", A, { kind: "observe", intent: "Look" }), 0)),
    ).toEqual({ requestId: "r2", clientId: X, kind: "observe", intent: "Look" });
    // An act names its steps and the token of the observation its snapshot id named; a snapshot
    // the conversation does not keep gives no token, and the document refuses the list.
    const act = connected();
    expect(
      openedOf(act.requests.ask({ ...call("r3", A, ACT), token: "token-of-page_1" }, 0)),
    ).toEqual({
      requestId: "r3",
      clientId: X,
      kind: "act",
      intent: "Rename the profile to Ada",
      token: "token-of-page_1",
      steps: ACT.steps,
    });
    const unknown = connected();
    expect(openedOf(unknown.requests.ask(call("r4", A, ACT), 0))).toEqual({
      requestId: "r4",
      clientId: X,
      kind: "act",
      intent: "Rename the profile to Ada",
      steps: ACT.steps,
    });
    // A conversation whose data tools wrote rows asks the document to read its queries again.
    const written = connected();
    expect(
      openedOf(
        written.requests.ask(
          call("r5", A, { kind: "observe", intent: "Look", rowsWritten: true }),
          0,
        ),
      ),
    ).toEqual({ requestId: "r5", clientId: X, kind: "observe", intent: "Look", rowsWritten: true });
    // A replayed act names the recorded call's step results: the document answers a recorded
    // refusal instead of running that step.
    const recordedSteps = [
      { kind: "click", outcome: "target-covered", detail: "covered" },
    ] as const;
    const replayed = connected();
    expect(
      openedOf(replayed.requests.ask(call("r6", A, { ...ACT, recordedSteps }), 0)),
    ).toMatchObject({ requestId: "r6", kind: "act", steps: ACT.steps, recordedSteps });
  });

  it.each<{
    readonly name: string;
    readonly from: AppSenderV1 | undefined;
    readonly pages?: readonly string[];
    readonly reason: string;
    readonly message: RegExp;
  }>([
    {
      name: "a turn with no sender",
      from: undefined,
      reason: "app-detached",
      message: /came from no browser tab/u,
    },
    {
      name: "a message that turned app use off",
      from: appSenderOf(X, TAB, { appUse: false }),
      reason: "app-use-off",
      message: /turned off/u,
    },
    {
      name: "a message from a page with no app",
      from: appSenderOf(X, TAB, { noApp: true }),
      reason: "app-detached",
      message: /shows no app/u,
    },
    {
      name: "app use off wins over a page with no app",
      from: appSenderOf(X, TAB, { appUse: false, noApp: true }),
      reason: "app-use-off",
      message: /turned off/u,
    },
    {
      name: "a sender that is no counted page, with no tab",
      from: sender(Y, null),
      reason: "app-detached",
      message: /no open page showing this chat/u,
    },
    {
      name: "a tab whose newest document is no counted page",
      from: sender(Y, TAB),
      pages: [],
      reason: "app-detached",
      message: /no open page showing this chat/u,
    },
  ])("refuses $name: $reason, and nothing opens", ({ from, pages, reason, message }) => {
    const h = connected();
    if (pages !== undefined) h.count(A, ...pages);
    // A saved result's `observe` asks the same question: no request could run.
    expect(h.requests.canRun(A, from)).toBe(false);
    for (const request of [OBSERVE, ACT]) {
      const effects = h.requests.ask(call("r1", A, request, from ?? null), 0);
      expect(told(effects)).toEqual([`r1 refuses ${reason}`]);
      expect(answerOf(effects)).toMatchObject({
        outcome: "refused",
        diagnostics: [
          {
            code: "KST_APP_OBSERVATION_UNAVAILABLE",
            fault: "user",
            message: expect.stringMatching(message),
            repair: {
              id: "follow-app-refusal",
              params: { reason, tool: request.kind === "act" ? "app_act" : "app_observe" },
            },
          },
        ],
      });
    }
    expect(h.requests.due()).toBeUndefined();
  });

  it("refuses another conversation's request on a busy tab, by document and by tab id", () => {
    const h = connected();
    expect(h.requests.canRun(A, sender())).toBe(true);
    expect(told(h.requests.ask(call("r1"), 0))).toEqual([`r1 opens in ${X} as observe`]);
    expect(told(h.requests.ask(call("r2", B), 0))).toEqual(["r2 refuses tab-busy"]);
    // A busy tab runs the next request once this one ends: it can run one.
    expect([h.requests.canRun(A, sender()), h.requests.canRun(B, sender())]).toEqual([true, true]);
    // A duplicated tab shares the id: its other document is the same tab.
    h.opened(Y, TAB, 0);
    h.count(B, X, Y);
    expect(told(h.requests.ask(call("r3", B, OBSERVE, sender(Y)), 0))).toEqual([
      "r3 refuses tab-busy",
    ]);
    // Another tab is free.
    h.opened(Z, "tab-2", 0);
    h.count(B, Z);
    expect(told(h.requests.ask(call("r4", B, OBSERVE, sender(Z, "tab-2")), 0))).toEqual([
      `r4 opens in ${Z} as observe`,
    ]);
    // The tab is free once its request ended.
    h.requests.started(A, "r1", X, "/tasks", "visible");
    h.requests.result(A, "r1", X, VISIBLE, 5);
    h.count(B, X);
    expect(told(h.requests.cancel(B, "r4", 5))).toEqual([
      "r4 closes cancelled",
      "r4 refuses app-timeout",
    ]);
    expect(told(h.requests.ask(call("r5", B), 5))).toEqual([`r5 opens in ${X} as observe`]);
  });
});

describe("the tab map", () => {
  it("targets the sender's document while it is a counted page, else the tab's newest document", () => {
    const h = connected();
    // A second document shares the tab id (a duplicated tab): the newest holds it.
    h.opened(Y, TAB, 0);
    expect([h.requests.tabOf(X), h.requests.tabOf(Y), h.requests.tabOf(Z)]).toEqual([
      TAB,
      TAB,
      undefined,
    ]);
    h.count(A, X, Y);
    expect(openedOf(h.requests.ask(call("r1"), 0))!.clientId).toBe(X);
    h.requests.cancel(A, "r1", 0);
    // The sender's document left the chat: the tab's newest document runs the request.
    h.count(A, Y);
    expect(h.requests.canRun(A, sender())).toBe(true);
    expect(openedOf(h.requests.ask(call("r2"), 0))!.clientId).toBe(Y);
    h.requests.cancel(A, "r2", 0);
    // The newest document's carrier ended: the tab names no document until one opens.
    h.ended(Y, 0);
    expect(h.requests.canRun(A, sender())).toBe(false);
    expect(told(h.requests.ask(call("r3"), 0))).toEqual(["r3 refuses app-detached"]);
    // An older document ending leaves the newest holding the tab.
    h.opened(Y, TAB, 0);
    h.ended(X, 0);
    expect(openedOf(h.requests.ask(call("r4"), 0))!.clientId).toBe(Y);
  });

  it("remembers the tab a document's latest carrier named after that carrier ended", () => {
    const h = registry();
    expect(h.requests.lastTabOf(X)).toBeUndefined();
    h.opened(X, TAB, 0);
    h.ended(X, 1);
    // What the document posts as it goes away still belongs to its tab.
    expect(h.requests.tabOf(X)).toBeUndefined();
    expect(h.requests.lastTabOf(X)).toBe(TAB);
    h.opened(X, undefined, 2);
    expect(h.requests.lastTabOf(X)).toBeUndefined();
  });

  it("runs a request in a document that named no tab", () => {
    const h = registry();
    h.opened(X, undefined, 0);
    h.count(A, X);
    expect(told(h.requests.ask(call("r1", A, OBSERVE, sender(X, null)), 0))).toEqual([
      `r1 opens in ${X} as observe`,
    ]);
    // A document that opened no carrier runs one too.
    h.count(B, Z);
    expect(told(h.requests.ask(call("r2", B, OBSERVE, sender(Z, null)), 0))).toEqual([
      `r2 opens in ${Z} as observe`,
    ]);
  });

  it("knows a carrier that opened before its document reached Helm: it reads the gateway's record", () => {
    const h = registry();
    // Both carriers opened while their documents were anyone's pages: the registry heard nothing.
    h.carriers.opened(X, TAB);
    h.carriers.opened(Y, TAB);
    expect([h.requests.tabOf(X), h.requests.lastTabOf(Y)]).toEqual([TAB, TAB]);
    // The sender's document left the chat: its tab's newest document runs the request.
    h.count(A, Y);
    expect(h.requests.canRun(A, sender())).toBe(true);
    expect(told(h.requests.ask(call("r1"), 0))).toEqual([`r1 opens in ${Y} as observe`]);
    // The tab is busy by its id, which only the record names for X.
    h.count(B, X);
    expect(told(h.requests.ask(call("r2", B, OBSERVE, sender(X, null)), 0))).toEqual([
      "r2 refuses tab-busy",
    ]);
  });
});

describe("the gateway's carrier record", () => {
  it("keeps each document's tab, its first-connect order and whether its carrier is open", () => {
    const carriers = new DocumentCarrierTable();
    expect([carriers.of(X), carriers.newest(TAB), carriers.connected()]).toEqual([
      undefined,
      undefined,
      0,
    ]);
    // An end with no open carrier is none.
    expect(carriers.ended(X)).toBe(false);
    carriers.opened(X, TAB);
    carriers.opened(Y, TAB);
    carriers.opened(Z, undefined);
    expect([carriers.of(X), carriers.of(Y), carriers.of(Z)]).toEqual([
      { tabId: TAB, order: 1, open: true },
      { tabId: TAB, order: 2, open: true },
      { tabId: undefined, order: 3, open: true },
    ]);
    // A duplicated tab shares the id: the document that connected last holds it.
    expect(carriers.newest(TAB)).toBe(Y);
    // An older document's end leaves the tab with the newest; the newest's end leaves it empty.
    expect([carriers.ended(X), carriers.newest(TAB)]).toEqual([true, Y]);
    expect([carriers.ended(Y), carriers.ended(Y), carriers.newest(TAB)]).toEqual([
      true,
      false,
      undefined,
    ]);
    // A document keeps its tab after the end and its order across carriers; an ended carrier
    // says how many documents had connected then.
    expect(carriers.of(X)).toEqual({ tabId: TAB, order: 1, open: false, endedAt: 3 });
    carriers.opened(X, TAB);
    expect([carriers.of(X), carriers.newest(TAB), carriers.connected()]).toEqual([
      { tabId: TAB, order: 1, open: true },
      X,
      3,
    ]);
    // The gateway forgot its documents: one that connects later is still a later one.
    carriers.clear();
    expect([carriers.of(X), carriers.newest(TAB), carriers.connected()]).toEqual([
      undefined,
      undefined,
      3,
    ]);
    carriers.opened(X, TAB);
    expect(carriers.of(X)).toEqual({ tabId: TAB, order: 4, open: true });
  });
});

describe("the target's answers", () => {
  it("answers an act's observation with from, release, visibility and the steps", () => {
    const h = connected();
    h.requests.ask(call("r1", A, ACT), 0);
    expect(h.requests.started(A, "r1", X, "/tasks?filter=open#top", "visible")).toBe(true);
    // A second start does not move `from`.
    expect(h.requests.started(A, "r1", X, "/elsewhere", "visible")).toBe(true);
    const steps = [{ kind: "click", outcome: "ok" }] as const;
    const effects = h.requests.result(
      A,
      "r1",
      X,
      { visibility: "hidden", release: "behind", page: PAGE, steps },
      10,
    );
    expect(effects).toEqual([
      {
        kind: "publish",
        conversationId: A,
        action: { type: "app-request-closed", requestId: "r1", reason: "completed", steps },
      },
      {
        kind: "answer",
        requestId: "r1",
        result: {
          outcome: "ok",
          ended: "completed",
          from: "/tasks?filter=open#top",
          release: "behind",
          visibility: "hidden",
          page: PAGE,
          steps,
        },
      },
    ]);
    expect(h.requests.due()).toBeUndefined();
  });

  it.each([
    {
      answer: { unavailable: "no-app" },
      message: "The tab answered, but its page shows no running app to observe.",
    },
    {
      answer: { unavailable: "no-page-port" },
      message: "The tab answered, but its page cannot run app requests.",
    },
    {
      answer: { unavailable: "page-error" },
      message: "The tab answered, but its page failed while it ran the request.",
    },
    {
      answer: { unavailable: "snapshot-unread", detail: "Its version is not the running one." },
      message:
        "The tab answered, but the service did not take its snapshot. Its version is not the running one.",
    },
    {
      answer: { unavailable: "agent-stopped" },
      message:
        "The tab answered, but the chat's agent had stopped, so its observation was not kept.",
    },
  ] as const)(
    "ends the call app-detached when the tab answered $answer.unavailable: the host's words, whole",
    ({ answer, message }) => {
      const h = connected();
      h.requests.ask(call("r1", A, ACT), 0);
      h.requests.started(A, "r1", X, "/tasks", "visible");
      const effects = h.requests.result(A, "r1", X, { visibility: "hidden", ...answer }, 10);
      expect(told(effects)).toEqual(["r1 closes app-detached", "r1 refuses app-detached"]);
      // Nothing says no tab can run it, or asks for the page to be opened: the tab answered.
      expect(answerOf(effects)).toMatchObject({
        outcome: "refused",
        from: "/tasks",
        visibility: "hidden",
        diagnostics: [{ message }],
      });
    },
  );

  it("hears only the open request's target document", () => {
    const h = connected();
    h.opened(Y, "tab-2", 0);
    h.requests.ask(call("r1"), 0);
    // Another document, another request id, another conversation.
    expect(h.requests.expects(A, "r1", Y)).toBe(false);
    expect(h.requests.started(A, "r1", Y, "/tasks", "visible")).toBe(false);
    expect(h.requests.started(A, "r0", X, "/tasks", "visible")).toBe(false);
    expect(h.requests.started(B, "r1", X, "/tasks", "visible")).toBe(false);
    expect(h.requests.stop(A, "r1", Y, 1)).toBeUndefined();
    expect(h.requests.result(A, "r1", Y, VISIBLE, 1)).toBeUndefined();
    // A result before `app_started` has no `from` to answer with.
    expect(h.requests.expects(A, "r1", X)).toBe(true);
    expect(h.requests.expects(A, "r1", X, true)).toBe(false);
    expect(h.requests.result(A, "r1", X, VISIBLE, 1)).toBeUndefined();
    h.requests.started(A, "r1", X, "/tasks", "visible");
    expect(h.requests.expects(A, "r1", X, true)).toBe(true);
    expect(told(h.requests.result(A, "r1", X, VISIBLE, 1))).toEqual([
      "r1 closes completed",
      "r1 answers completed",
    ]);
    // The request closed: nothing more is heard for it.
    expect(h.requests.expects(A, "r1", X)).toBe(false);
    expect(h.requests.started(A, "r1", X, "/tasks", "visible")).toBe(false);
    expect(h.requests.result(A, "r1", X, VISIBLE, 2)).toBeUndefined();
    expect(h.requests.stop(A, "r1", X, 2)).toBeUndefined();
    expect(h.requests.cancel(A, "r1", 2)).toEqual([]);
  });

  it("ends the request stopped-by-user on the frame's Stop, and the conversation's waiting calls with it", () => {
    const h = connected();
    h.requests.ask(call("r1"), 0);
    // One assistant message's other calls wait behind it.
    h.requests.ask(call("r2", A, ACT), 0);
    h.requests.ask(call("r3"), 0);
    h.requests.started(A, "r1", X, "/tasks", "visible");
    const effects = h.requests.stop(A, "r1", X, 3);
    // Neither waiting call opens: the agent has not read the Stop yet.
    expect(told(effects)).toEqual([
      "r1 closes stopped-by-user",
      "r1 refuses stopped-by-user",
      "r2 refuses stopped-by-user",
      "r3 refuses stopped-by-user",
    ]);
    expect(answerOf(effects)).toMatchObject({ outcome: "refused", from: "/tasks" });
    expect(effects!.at(-2)).toMatchObject({
      result: {
        diagnostics: [{ repair: { params: { reason: "stopped-by-user", tool: "app_act" } } }],
      },
    });
    expect(h.requests.due()).toBeUndefined();
    // A call after the Stop opens: the agent decides with the Stop read.
    expect(told(h.requests.ask(call("r4"), 4))).toEqual([`r4 opens in ${X} as observe`]);
  });
});

describe("an act's steps", () => {
  const FILLED = { kind: "fill", target: "Display name", outcome: "ok" } as const;

  it("hears app_step only from the act's started target, for a step of its list after the ones it reports", () => {
    const h = connected();
    h.requests.ask(call("r1", A, ACT), 0);
    // Before app_started there is no run to name a step of.
    expect(h.requests.step(A, "r1", X, 0, [])).toBe(false);
    h.requests.started(A, "r1", X, "/settings", "visible");
    expect(h.requests.step(A, "r1", Y, 0, [])).toBe(false);
    expect(h.requests.step(A, "r0", X, 0, [])).toBe(false);
    // The list has three steps; the outcomes before a step are one per earlier step.
    expect(h.requests.step(A, "r1", X, 3, [FILLED, FILLED, FILLED])).toBe(false);
    expect(h.requests.step(A, "r1", X, 1, [])).toBe(false);
    expect(h.requests.step(A, "r1", X, 0, [])).toBe(true);
    expect(h.requests.step(A, "r1", X, 1, [FILLED])).toBe(true);
    // An observation has no steps.
    const observing = connected();
    observing.requests.ask(call("r2"), 0);
    observing.requests.started(A, "r2", X, "/tasks", "visible");
    expect(observing.requests.step(A, "r2", X, 0, [])).toBe(false);
  });

  it("answers the document's step outcomes and the final observation, with what had not settled", () => {
    const h = connected();
    h.requests.ask(call("r1", A, ACT), 0);
    h.requests.started(A, "r1", X, "/settings", "visible");
    h.requests.step(A, "r1", X, 0, []);
    const steps = [
      FILLED,
      { kind: "click", target: "Save", outcome: "ok", settled: false, pending: ["calls"] },
      { kind: "back", outcome: "ok" },
    ] as const;
    const effects = h.requests.result(
      A,
      "r1",
      X,
      { ...VISIBLE, steps, settled: false, pending: ["mutations"] },
      5,
    );
    expect(effects![0]).toEqual({
      kind: "publish",
      conversationId: A,
      action: { type: "app-request-closed", requestId: "r1", reason: "completed", steps },
    });
    // What the document reported wins over what its app_step said: no step was left running.
    // A current release and a visible tab are the defaults the result leaves out.
    expect(answerOf(effects)).toEqual({
      outcome: "ok",
      ended: "completed",
      from: "/settings",
      page: PAGE,
      settled: false,
      pending: ["mutations"],
      steps,
    });
  });

  it("ends interrupted-by-user when the person's input ended the run, and refuses the calls waiting behind it", () => {
    const h = connected();
    h.requests.ask(call("r1", A, ACT), 0);
    // The same assistant message's other calls.
    h.requests.ask(call("r2", A, ACT), 0);
    h.requests.ask(call("r3"), 0);
    h.requests.started(A, "r1", X, "/settings", "visible");
    const effects = h.requests.result(
      A,
      "r1",
      X,
      { ...VISIBLE, steps: [FILLED], interrupted: true },
      5,
    );
    expect(told(effects)).toEqual([
      "r1 closes interrupted-by-user",
      "r1 answers interrupted-by-user",
      "r2 refuses interrupted-by-user",
      "r3 refuses interrupted-by-user",
    ]);
    expect(answerOf(effects)).toMatchObject({ outcome: "ok", steps: [FILLED] });
    expect(effects!.at(-1)).toMatchObject({
      result: {
        diagnostics: [
          {
            message: expect.stringMatching(/ended an earlier request of this message/u),
            repair: { params: { reason: "interrupted-by-user", tool: "app_observe" } },
          },
        ],
      },
    });
    expect(h.requests.due()).toBeUndefined();
    // A call made after the agent read the ending runs.
    expect(told(h.requests.ask(call("r4"), 6))).toEqual([`r4 opens in ${X} as observe`]);
  });

  it("hears interrupted and steps only from an act: an observation ends completed without them", () => {
    const h = connected();
    h.requests.ask(call("r1"), 0);
    h.requests.ask(call("r2"), 0);
    h.requests.started(A, "r1", X, "/tasks", "visible");
    const effects = h.requests.result(
      A,
      "r1",
      X,
      { ...VISIBLE, steps: [FILLED], interrupted: true },
      5,
    );
    expect(told(effects)).toEqual([
      "r1 closes completed",
      "r1 answers completed",
      `r2 opens in ${X} as observe`,
    ]);
    expect(answerOf(effects)).not.toHaveProperty("steps");
  });

  it("keeps the steps its document reported when the document failed without them", () => {
    const h = connected();
    h.requests.ask(call("r1", A, ACT), 0);
    h.requests.started(A, "r1", X, "/settings", "visible");
    h.requests.step(A, "r1", X, 0, []);
    h.requests.step(A, "r1", X, 1, [FILLED]);
    const effects = h.requests.result(
      A,
      "r1",
      X,
      { visibility: "visible", unavailable: "page-error" },
      5,
    );
    expect(effects![0]).toMatchObject({ action: { reason: "app-detached", steps: [FILLED] } });
    expect(answerOf(effects)).toMatchObject({
      outcome: "refused",
      steps: [FILLED],
      stepRunning: 1,
      diagnostics: [{ repair: { params: { reason: "app-detached" } } }],
    });
    // The steps a failing document sends win: it knows the step it failed after.
    const sent = connected();
    sent.requests.ask(call("r1", A, ACT), 0);
    sent.requests.started(A, "r1", X, "/settings", "visible");
    sent.requests.step(A, "r1", X, 1, [FILLED]);
    const reported = sent.requests.result(
      A,
      "r1",
      X,
      { visibility: "visible", unavailable: "page-error", steps: [FILLED, FILLED] },
      5,
    );
    expect(answerOf(reported)).toMatchObject({ steps: [FILLED, FILLED] });
    expect(answerOf(reported)).not.toHaveProperty("stepRunning");
  });

  it("names the step a replaced document had started, with the outcomes before it, and runs no later step", () => {
    const h = connected();
    h.requests.ask({ ...call("r1", A, ACT), token: "o1" }, 0);
    h.requests.started(A, "r1", X, "/settings", "visible");
    h.requests.step(A, "r1", X, 0, []);
    h.requests.step(A, "r1", X, 1, [FILLED]);
    // Step 1 (the click) reloads the page.
    h.ended(X, 1_000);
    h.opened(Y, TAB, 1_500);
    h.count(A, Y);
    // The successor observes where it is: no steps, no token, the act's intent.
    expect(openedOf(h.requests.pagesChanged(A, 2_000))).toEqual({
      requestId: "r1",
      clientId: Y,
      kind: "observe",
      intent: "Rename the profile to Ada",
    });
    // The old document's step report is over; the successor's start keeps `from`.
    expect(h.requests.step(A, "r1", X, 2, [FILLED, FILLED])).toBe(false);
    h.requests.started(A, "r1", Y, "/settings?saved", "visible");
    const effects = h.requests.result(A, "r1", Y, VISIBLE, 2_500);
    expect(effects![0]).toMatchObject({
      action: { type: "app-request-closed", reason: "document-replaced", steps: [FILLED] },
    });
    expect(answerOf(effects)).toMatchObject({
      outcome: "ok",
      ended: "document-replaced",
      from: "/settings",
      page: PAGE,
      steps: [FILLED],
      stepRunning: 1,
    });
  });

  it("carries the steps the document reported on an ending the host decides", () => {
    // No successor: the document left during step 0.
    const gone = connected();
    gone.requests.ask(call("r1", A, ACT), 0);
    gone.requests.started(A, "r1", X, "/settings", "visible");
    gone.requests.step(A, "r1", X, 0, []);
    gone.ended(X, 1_000);
    const detached = gone.requests.tick(1_000 + APP_REPLACEMENT_WAIT_MS);
    expect(detached[0]).toMatchObject({ action: { reason: "app-detached", steps: [] } });
    expect(answerOf(detached)).toMatchObject({
      outcome: "refused",
      steps: [],
      stepRunning: 0,
      diagnostics: [{ repair: { params: { reason: "app-detached" } } }],
    });
    // The deadline while step 2 ran.
    const late = connected();
    late.requests.ask(call("r1", A, ACT), 0);
    late.requests.started(A, "r1", X, "/settings", "visible");
    late.requests.step(A, "r1", X, 2, [FILLED, FILLED]);
    const timeout = late.requests.tick(APP_REQUEST_DEADLINE_MS + 3 * APP_STEP_DEADLINE_MS);
    expect(answerOf(timeout)).toMatchObject({
      outcome: "refused",
      steps: [FILLED, FILLED],
      stepRunning: 2,
    });
    // An act that never began a step reports none.
    const early = connected();
    early.requests.ask(call("r1", A, ACT), 0);
    early.requests.started(A, "r1", X, "/settings", "visible");
    const stopped = answerOf(early.requests.stop(A, "r1", X, 1))!;
    expect(stopped).not.toHaveProperty("steps");
    expect(stopped).not.toHaveProperty("stepRunning");
  });
});

describe("the signal and the deadline", () => {
  it("closes an open request cancelled on the call's signal", () => {
    const h = connected();
    h.requests.ask(call("r1"), 0);
    const effects = h.requests.cancel(A, "r1", 1);
    expect(told(effects)).toEqual(["r1 closes cancelled", "r1 refuses app-timeout"]);
    expect(answerOf(effects)).toMatchObject({
      diagnostics: [{ message: expect.stringMatching(/cancelled before the tab answered/u) }],
    });
  });

  it.each([
    { name: "an observation", request: OBSERVE, limit: APP_REQUEST_DEADLINE_MS },
    {
      name: "an act of three steps",
      request: ACT,
      limit: APP_REQUEST_DEADLINE_MS + 3 * APP_STEP_DEADLINE_MS,
    },
  ])("ends $name app-timeout at its limit", ({ request, limit }) => {
    expect([APP_REQUEST_DEADLINE_MS, APP_STEP_DEADLINE_MS]).toEqual([60_000, 6_000]);
    const h = connected();
    h.requests.ask(call("r1", A, request), 1_000);
    h.requests.started(A, "r1", X, "/tasks", "visible");
    expect(h.requests.due()).toBe(1_000 + limit);
    expect(h.requests.tick(1_000 + limit - 1)).toEqual([]);
    const effects = h.requests.tick(1_000 + limit);
    expect(told(effects)).toEqual(["r1 closes app-timeout", "r1 refuses app-timeout"]);
    expect(answerOf(effects)).toMatchObject({
      from: "/tasks",
      diagnostics: [
        { repair: { params: { tool: request.kind === "act" ? "app_act" : "app_observe" } } },
      ],
    });
    expect(h.requests.due()).toBeUndefined();
    expect(h.requests.tick(1_000 + limit + 1)).toEqual([]);
  });

  it("reads a configured limit when a request opens", () => {
    let limit = 1_500;
    const requests = new AppRequests(
      { pages: () => new Set([X]), cursor: () => undefined, carriers: new DocumentCarrierTable() },
      () => limit,
    );
    requests.ask(call("r1"), 100);
    // The open request keeps the limit it opened with.
    limit = 9_000;
    expect(requests.due()).toBe(1_600);
    expect(told(requests.tick(1_600))).toEqual(["r1 closes app-timeout", "r1 refuses app-timeout"]);
    requests.ask(call("r2", A, ACT), 2_000);
    expect(requests.due()).toBe(2_000 + 9_000 + 3 * APP_STEP_DEADLINE_MS);
  });

  it("answers every open and waiting call when the service closes", () => {
    const h = connected();
    h.requests.ask(call("r1"), 0);
    h.requests.ask(call("r2"), 0);
    expect(told(h.requests.close(1))).toEqual([
      "r2 refuses app-timeout",
      "r1 closes cancelled",
      "r1 refuses app-timeout",
    ]);
    expect(h.requests.due()).toBeUndefined();
  });
});

describe("a carrier that ends", () => {
  it("continues the request when the same document opens its carrier again within the wait", () => {
    const h = connected();
    h.requests.ask(call("r1"), 0);
    h.requests.started(A, "r1", X, "/tasks", "visible");
    expect(h.ended(X, 1_000)).toEqual([]);
    expect([APP_REPLACEMENT_WAIT_MS, h.requests.due()]).toEqual([10_000, 11_000]);
    expect(h.opened(X, TAB, 4_000)).toEqual([]);
    // The wait is over; the request keeps its own deadline.
    expect(h.requests.due()).toBe(APP_REQUEST_DEADLINE_MS);
    expect(h.requests.tick(11_000)).toEqual([]);
    expect(told(h.requests.result(A, "r1", X, VISIBLE, 12_000))).toEqual([
      "r1 closes completed",
      "r1 answers completed",
    ]);
  });

  it("ends the call app-detached when no document of the tab came back within the wait", () => {
    const h = connected();
    h.requests.ask(call("r1"), 0);
    h.requests.started(A, "r1", X, "/tasks", "visible");
    h.ended(X, 1_000);
    expect(h.requests.tick(10_999)).toEqual([]);
    const effects = h.requests.tick(11_000);
    expect(told(effects)).toEqual(["r1 closes app-detached", "r1 refuses app-detached"]);
    const answer = answerOf(effects)!;
    expect(answer).toMatchObject({ outcome: "refused", from: "/tasks" });
    expect(answer).not.toHaveProperty("visibility");
    expect(JSON.stringify(answer)).not.toMatch(/was hidden/u);
    // The document opening its carrier after the wait finds no request.
    expect(h.opened(X, TAB, 12_000)).toEqual([]);
    expect(h.requests.expects(A, "r1", X)).toBe(false);
  });

  it("says the tab was hidden when the document started the request hidden: the tab's first request too", () => {
    const h = connected();
    h.requests.ask(call("r1"), 0);
    h.requests.started(A, "r1", X, "/tasks", "hidden");
    h.ended(X, 3);
    const answer = answerOf(h.requests.tick(3 + APP_REPLACEMENT_WAIT_MS))!;
    expect(answer).toMatchObject({
      outcome: "refused",
      visibility: "hidden",
      diagnostics: [
        {
          message: expect.stringMatching(/The tab was hidden, so its new document may not have/u),
          repair: { params: { reason: "app-detached" } },
        },
      ],
    });
  });

  describe("before the call opens", () => {
    /** X's carrier ended at 1,000: X is no counted page while its document reconnects. */
    function reconnecting() {
      const h = connected();
      h.ended(X, 1_000);
      h.count(A);
      return h;
    }

    it("opens in the sender's document and waits for it as an open request does", () => {
      const h = reconnecting();
      // A saved result's `observe` asks the same question.
      expect(h.requests.canRun(A, sender())).toBe(true);
      expect(told(h.requests.ask(call("r1"), 2_000))).toEqual([`r1 opens in ${X} as observe`]);
      expect(h.requests.due()).toBe(2_000 + APP_REPLACEMENT_WAIT_MS);
      // The tab is X's meanwhile.
      expect(told(h.requests.ask(call("r2", B), 2_100))).toEqual(["r2 refuses tab-busy"]);
      // The document opens its carrier again and reads the request from the chat's state.
      expect(h.opened(X, TAB, 3_000)).toEqual([]);
      h.count(A, X);
      expect(h.requests.due()).toBe(2_000 + APP_REQUEST_DEADLINE_MS);
      expect(h.requests.started(A, "r1", X, "/tasks", "visible")).toBe(true);
      expect(told(h.requests.result(A, "r1", X, VISIBLE, 3_500))).toEqual([
        "r1 closes completed",
        "r1 answers completed",
      ]);
    });

    it("ends the call app-detached when the document did not come back within the wait", () => {
      const h = reconnecting();
      h.requests.ask(call("r1"), 2_000);
      expect(h.requests.tick(2_000 + APP_REPLACEMENT_WAIT_MS - 1)).toEqual([]);
      expect(told(h.requests.tick(2_000 + APP_REPLACEMENT_WAIT_MS))).toEqual([
        "r1 closes app-detached",
        "r1 refuses app-detached",
      ]);
    });

    it("follows the tab's document that first connected after the sender's carrier ended", () => {
      // Connected after the end, before the call, and subscribed after it: a reload.
      const reloaded = reconnecting();
      reloaded.opened(Y, TAB, 1_500);
      reloaded.requests.ask(call("r1"), 2_000);
      reloaded.count(A, Y);
      expect(told(reloaded.requests.pagesChanged(A, 2_500))).toEqual([
        `r1 opens in ${Y} as observe`,
      ]);
      // A duplicated tab's document, connected before the end, is no successor.
      const duplicated = connected();
      duplicated.opened(Y, TAB, 500);
      duplicated.count(A, X);
      duplicated.ended(X, 1_000);
      duplicated.count(A);
      expect(told(duplicated.requests.ask(call("r1"), 2_000))).toEqual([
        `r1 opens in ${X} as observe`,
      ]);
      duplicated.count(A, Y);
      expect(duplicated.requests.pagesChanged(A, 2_500)).toEqual([]);
    });

    it("refuses at once a sender whose carrier is open, or that the gateway forgot", () => {
      const open = connected();
      open.count(A);
      expect(told(open.requests.ask(call("r1"), 0))).toEqual(["r1 refuses app-detached"]);
      const forgotten = reconnecting();
      forgotten.carriers.clear();
      expect(forgotten.requests.canRun(A, sender())).toBe(false);
      expect(told(forgotten.requests.ask(call("r1"), 2_000))).toEqual(["r1 refuses app-detached"]);
    });
  });

  it("cannot follow a replaced document that named no tab", () => {
    const h = registry();
    h.opened(X, undefined, 0);
    h.count(A, X);
    h.requests.ask(call("r1", A, OBSERVE, sender(X, null)), 0);
    h.ended(X, 0);
    h.opened(Y, undefined, 1);
    h.count(A, Y);
    expect(h.requests.pagesChanged(A, 2)).toEqual([]);
    expect(told(h.requests.tick(APP_REPLACEMENT_WAIT_MS))).toEqual([
      "r1 closes app-detached",
      "r1 refuses app-detached",
    ]);
  });
});

describe("a replaced document", () => {
  /** r1 open in X and started on /tasks, then X's carrier ended at 1,000. */
  function replaced(request: AppRequestV1 = OBSERVE) {
    const h = connected();
    h.cursors.set(A, { epoch: "epoch-1", seq: 7 });
    h.requests.ask(call("r1", A, request), 0);
    h.requests.started(A, "r1", X, "/tasks", "visible");
    expect(h.ended(X, 1_000)).toEqual([]);
    return h;
  }

  it.each([
    { name: "an observation", request: OBSERVE },
    { name: "an act", request: ACT },
  ])(
    "retargets $name to the tab's new document once it is a counted page, as an observation",
    ({ request }) => {
      const h = replaced(request);
      // Connected, not yet subscribed: nothing changes.
      expect(h.opened(Y, TAB, 2_000)).toEqual([]);
      expect(h.requests.pagesChanged(A, 2_500)).toEqual([]);
      h.cursors.set(A, { epoch: "epoch-1", seq: 8 });
      h.count(A, Y);
      // The same request id names the new document: it observes where it is, at the release now
      // served, and keeps the call's intent.
      expect(h.requests.pagesChanged(A, 3_000)).toEqual([
        {
          kind: "publish",
          conversationId: A,
          action: {
            type: "app-request-opened",
            request: {
              requestId: "r1",
              clientId: Y,
              kind: "observe",
              intent: request.intent,
              cursor: { epoch: "epoch-1", seq: 8 },
            },
          },
        },
      ]);
      // The observation has its own limit from here; the wait is over.
      expect(h.requests.due()).toBe(3_000 + APP_REQUEST_DEADLINE_MS);
      // The old document is no longer heard; the new one's start does not move `from`.
      expect(h.requests.result(A, "r1", X, VISIBLE, 3_100)).toBeUndefined();
      expect(h.requests.started(A, "r1", Y, "/tasks?reloaded", "visible")).toBe(true);
      const effects = h.requests.result(A, "r1", Y, VISIBLE, 3_200);
      expect(told(effects)).toEqual([
        "r1 closes document-replaced",
        "r1 answers document-replaced",
      ]);
      expect(answerOf(effects)).toMatchObject({
        outcome: "ok",
        ended: "document-replaced",
        from: "/tasks",
        page: PAGE,
      });
    },
  );

  it.each([
    { name: "before the request opened", early: true },
    { name: "during the request", early: false },
  ])(
    "leaves a duplicated tab's document, connected $name, alone when the target's carrier ends",
    ({ early }) => {
      /**
       * r1 runs in X. Y shares X's tab id (the browser copied `sessionStorage`), holds it as the
       * newest document and is a counted page of the same chat. Then X's carrier ended at 1,000.
       */
      const duplicated = () => {
        const h = connected();
        if (early) h.opened(Y, TAB, 0);
        h.count(A, X, Y);
        h.requests.ask(call("r1"), 0);
        h.requests.started(A, "r1", X, "/tasks", "visible");
        if (!early) h.opened(Y, TAB, 500);
        expect(h.requests.pagesChanged(A, 600)).toEqual([]);
        // Y was connected before the end: it replaces nothing.
        expect(h.ended(X, 1_000)).toEqual([]);
        expect(h.requests.pagesChanged(A, 1_100)).toEqual([]);
        return h;
      };
      // X opens its carrier again: the request continues in X.
      const back = duplicated();
      expect(back.opened(X, TAB, 2_000)).toEqual([]);
      expect(told(back.requests.result(A, "r1", X, VISIBLE, 2_100))).toEqual([
        "r1 closes completed",
        "r1 answers completed",
      ]);
      // X does not come back: the other tab is never observed in its place, also when its own
      // carrier opens again meanwhile (both dropped with the network).
      const gone = duplicated();
      gone.ended(Y, 1_200);
      expect(gone.opened(Y, TAB, 1_300)).toEqual([]);
      expect(gone.requests.pagesChanged(A, 1_400)).toEqual([]);
      expect(told(gone.requests.tick(1_000 + APP_REPLACEMENT_WAIT_MS))).toEqual([
        "r1 closes app-detached",
        "r1 refuses app-detached",
      ]);
      // A document of the tab that first connects after the end is X's replacement.
      const reloaded = duplicated();
      reloaded.opened(Z, TAB, 1_500);
      reloaded.count(A, Y, Z);
      expect(told(reloaded.requests.pagesChanged(A, 1_600))).toEqual([
        `r1 opens in ${Z} as observe`,
      ]);
    },
  );

  it("takes a last look at the wait's end, and ends app-detached when the document is still no counted page", () => {
    const counted = replaced();
    counted.opened(Y, TAB, 2_000);
    // It subscribed before it joined the feed: no page change was told.
    counted.count(A, Y);
    expect(told(counted.requests.tick(11_000))).toEqual([`r1 opens in ${Y} as observe`]);

    const never = replaced();
    never.opened(Y, TAB, 2_000);
    expect(told(never.requests.tick(11_000))).toEqual([
      "r1 closes app-detached",
      "r1 refuses app-detached",
    ]);
    // Counted too late: the request is gone.
    never.count(A, Y);
    expect(never.requests.pagesChanged(A, 12_000)).toEqual([]);
  });

  it("follows a second replacement", () => {
    const h = replaced();
    h.opened(Y, TAB, 2_000);
    h.count(A, Y);
    h.requests.pagesChanged(A, 2_000);
    h.ended(Y, 3_000);
    h.opened(Z, TAB, 4_000);
    h.count(A, Z);
    expect(told(h.requests.pagesChanged(A, 4_000))).toEqual([`r1 opens in ${Z} as observe`]);
  });

  it("follows a successor whose carrier it was never told of, once that reaches Helm as a counted page", () => {
    const h = replaced();
    // The new document's carrier opens before it subscribes: only the gateway's record has it.
    h.carriers.opened(Y, TAB);
    expect(h.requests.pagesChanged(A, 2_000)).toEqual([]);
    h.count(A, Y);
    expect(told(h.requests.pagesChanged(A, 2_500))).toEqual([`r1 opens in ${Y} as observe`]);
    // A document of the tab that had connected before the end is still no replacement.
    const duplicated = connected();
    duplicated.carriers.opened(Y, TAB);
    duplicated.count(A, X, Y);
    duplicated.requests.ask(call("r1"), 0);
    duplicated.ended(X, 1_000);
    expect(duplicated.requests.pagesChanged(A, 1_100)).toEqual([]);
  });

  it("waits for a successor when the gateway forgot the target's document, whatever its carrier", () => {
    const h = connected();
    h.requests.ask(call("r1"), 0);
    // A gateway reset: its record is gone, and Helm releases the client.
    h.carriers.clear();
    expect(h.requests.carrierEnded(X, 1_000)).toEqual([]);
    expect(h.requests.due()).toBe(1_000 + APP_REPLACEMENT_WAIT_MS);
    // A second end changes nothing.
    h.requests.carrierEnded(X, 5_000);
    expect(h.requests.due()).toBe(1_000 + APP_REPLACEMENT_WAIT_MS);
    h.opened(Y, TAB, 2_000);
    h.count(A, Y);
    expect(told(h.requests.pagesChanged(A, 2_100))).toEqual([`r1 opens in ${Y} as observe`]);
  });
});

describe("a conversation's own calls", () => {
  it("run one after the other, while another conversation's is refused tab-busy", () => {
    const h = connected();
    expect(told(h.requests.ask(call("r1"), 0))).toEqual([`r1 opens in ${X} as observe`]);
    // The same conversation's second and third calls wait; nothing is published or answered.
    expect(h.requests.ask(call("r2", A, ACT), 100)).toEqual([]);
    expect(h.requests.ask(call("r3"), 200)).toEqual([]);
    expect(told(h.requests.ask(call("b1", B), 300))).toEqual(["b1 refuses tab-busy"]);
    h.requests.started(A, "r1", X, "/tasks", "visible");
    // The first one's end opens the second, whose limit counts from now.
    expect(told(h.requests.result(A, "r1", X, VISIBLE, 50_000))).toEqual([
      "r1 closes completed",
      "r1 answers completed",
      `r2 opens in ${X} as act`,
    ]);
    expect(h.requests.due()).toBe(50_000 + APP_REQUEST_DEADLINE_MS + 3 * APP_STEP_DEADLINE_MS);
    expect(h.requests.tick(APP_REQUEST_DEADLINE_MS)).toEqual([]);
    // Its timeout opens the third.
    expect(told(h.requests.tick(h.requests.due()!))).toEqual([
      "r2 closes app-timeout",
      "r2 refuses app-timeout",
      `r3 opens in ${X} as observe`,
    ]);
  });

  it("answers a waiting call the signal cancelled without opening it", () => {
    const h = connected();
    h.requests.ask(call("r1"), 0);
    h.requests.ask(call("r2"), 0);
    h.requests.ask(call("r3"), 0);
    expect(told(h.requests.cancel(A, "r2", 1))).toEqual(["r2 refuses app-timeout"]);
    expect(told(h.requests.cancel(A, "r1", 2))).toEqual([
      "r1 closes cancelled",
      "r1 refuses app-timeout",
      `r3 opens in ${X} as observe`,
    ]);
  });

  it("refuses a waiting call that cannot open at its turn, and opens the next", () => {
    const h = connected();
    h.requests.ask(call("r1"), 0);
    h.requests.ask(call("r2", A, OBSERVE, appSenderOf(X, TAB, { appUse: false })), 0);
    h.requests.ask(call("r3"), 0);
    expect(told(h.requests.cancel(A, "r1", 1))).toEqual([
      "r1 closes cancelled",
      "r1 refuses app-timeout",
      "r2 refuses app-use-off",
      `r3 opens in ${X} as observe`,
    ]);
    // Its page set is read when it opens: a tab that left meanwhile detaches it.
    h.requests.ask(call("r4"), 2);
    h.count(A);
    expect(told(h.requests.cancel(A, "r3", 3))).toEqual([
      "r3 closes cancelled",
      "r3 refuses app-timeout",
      "r4 refuses app-detached",
    ]);
    // Nothing waits and nothing is open: the next call opens at once.
    h.count(A, X);
    expect(told(h.requests.ask(call("r5"), 4))).toEqual([`r5 opens in ${X} as observe`]);
  });
});

describe("senders and kept observations", () => {
  it("builds a sender from a message and reads a stored one back exactly", () => {
    expect(appSenderOf(X, TAB, {})).toEqual({ clientId: X, tabId: TAB });
    expect(appSenderOf(X, undefined, { appUse: false, noApp: true })).toEqual({
      clientId: X,
      appUse: false,
      noApp: true,
    });
    for (const stored of [appSenderOf(X, TAB, {}), appSenderOf(X, undefined, { noApp: true })])
      expect(ownAppSenderV1(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
    for (const junk of [
      null,
      [],
      {},
      { clientId: "" },
      { clientId: X, tabId: 3 },
      { clientId: X, appUse: true },
      { clientId: X, noApp: false },
      { clientId: X, extra: 1 },
    ])
      expect(() => ownAppSenderV1(junk)).toThrow(TypeError);
  });

  it("keeps the newest four observations", () => {
    expect(APP_OBSERVATIONS_KEPT).toBe(4);
    let kept: ReturnType<typeof keptAppObservations> = [];
    for (let at = 1; at <= 6; at += 1)
      kept = keptAppObservations(kept, {
        snapshotId: `page_${String(at)}`,
        token: `token-${String(at)}`,
        clientId: X,
      });
    expect(kept.map((row) => row.snapshotId)).toEqual(["page_3", "page_4", "page_5", "page_6"]);
  });
});

describe("the registry on a clock", () => {
  afterEach(() => vi.useRealTimers());

  function driven() {
    vi.useFakeTimers();
    const h = connected();
    const published: [string, AppRequestActionV1][] = [];
    const driver = driveAppRequests(h.requests, (conversationId, action) =>
      published.push([conversationId, action]),
    );
    const opened = () =>
      published.flatMap(([, action]) =>
        action.type === "app-request-opened" ? [action.request.requestId] : [],
      );
    const closed = () =>
      published.flatMap(([, action]) =>
        action.type === "app-request-closed" ? [action.reason] : [],
      );
    return { ...h, driver, opened, closed };
  }
  const reason = (result: AppRequestResultV1) =>
    result.outcome === "ok" ? result.ended : result.diagnostics[0].repair.params.reason;

  it("answers a call with its result, and wakes the registry at the deadline", async () => {
    const h = driven();
    const first = h.driver.call({ conversationId: A, request: OBSERVE, sender: sender() });
    const [requestId] = h.opened();
    expect(requestId).toMatch(/^app_[A-Za-z0-9_-]{16}$/u);
    h.requests.started(A, requestId!, X, "/tasks", "visible");
    h.driver.apply(h.requests.result(A, requestId!, X, VISIBLE, Date.now())!);
    await expect(first).resolves.toMatchObject({ outcome: "ok", ended: "completed" });

    const second = h.driver.call({ conversationId: A, request: OBSERVE, sender: sender() });
    await vi.advanceTimersByTimeAsync(APP_REQUEST_DEADLINE_MS - 1);
    expect(h.closed()).toEqual(["completed"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.closed()).toEqual(["completed", "app-timeout"]);
    expect(reason(await second)).toBe("app-timeout");
    // A refusal answers at once and opens nothing.
    expect(
      reason(await h.driver.call({ conversationId: A, request: OBSERVE, sender: undefined })),
    ).toBe("app-detached");
    expect(h.opened()).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels a call on its signal, before and after it opened, and every call on close", async () => {
    const h = driven();
    const aborted = new AbortController();
    aborted.abort();
    const never = await h.driver.call(
      { conversationId: A, request: OBSERVE, sender: sender() },
      aborted.signal,
    );
    expect([reason(never), h.opened()]).toEqual(["app-timeout", []]);

    const controller = new AbortController();
    const open = h.driver.call(
      { conversationId: A, request: OBSERVE, sender: sender() },
      controller.signal,
    );
    const waiting = h.driver.call({ conversationId: A, request: OBSERVE, sender: sender() });
    controller.abort();
    expect(reason(await open)).toBe("app-timeout");
    // The waiting call opened in its place; closing answers it and arms no wake.
    expect([h.opened().length, h.closed()]).toEqual([2, ["cancelled"]]);
    h.driver.close();
    expect(reason(await waiting)).toBe("app-timeout");
    expect(h.closed()).toEqual(["cancelled", "cancelled"]);
    expect(vi.getTimerCount()).toBe(0);
    expect(
      reason(await h.driver.call({ conversationId: A, request: OBSERVE, sender: sender() })),
    ).toBe("app-timeout");
  });
});
