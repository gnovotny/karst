/**
 * App requests: the `app_observe` and `app_act` calls the project's conversations have open in
 * browser tabs. {@link AppRequests} is deterministic state with no I/O and no timers: every step
 * takes the time and returns its effects, an action to publish into a conversation's state or a
 * call's answer. One registry serves every conversation, so a tab runs one request at a time across
 * them. {@link driveAppRequests} runs it on the service's clock.
 *
 * A tab is a tab id (`karst.tab-id.v1`), a document a gateway client id. A document names its tab
 * when it opens its carrier; the gateway keeps that record (`gateway/carriers.ts`) and the registry
 * reads it, so it knows the carrier of a document that opened it before reaching Helm. A request
 * targets the document that sent the turn's message while that is a counted page of the
 * conversation, else the newest document of its tab, else the sender's while its carrier is down:
 * it opens there and waits as below.
 *
 * A request ends on the target's result, its Stop, the call's signal, its deadline, or when its
 * document goes away. A carrier that ends starts a wait: the same document opening its carrier again
 * continues the request; another document of the tab that first connects after that end and
 * becomes a counted page takes it over as an observation, and the call answers
 * `document-replaced`; else the call answers `app-detached`. A document of the tab that had
 * connected before is a duplicated tab's, not a replacement, and takes nothing over.
 *
 * A conversation's own calls run one after the other: Pi runs the tool calls of one assistant
 * message in parallel. `tab-busy` refuses only a request of another conversation. The frame's Stop
 * and the person's own input in the app also end the conversation's waiting calls: the agent has
 * not read the ending when they would open.
 *
 * An act's document says before each step which step it starts and how the earlier ones ended
 * (`app_step`), so a request whose document goes away during a step names that step
 * (`stepRunning`) and the outcomes before it.
 */
import { randomToken } from "@karst/crypto";
import type { PageContextToolResultV1 } from "@karst/atlas";
import type {
  AppReleaseV1,
  AppRequestCloseReasonV1,
  AppRequestKindV1,
  AppRequestRefusalV1,
  AppRequestResultV1,
  AppRequestV1,
  AppSettlePendingV1,
  AppStepResultV1,
  AppUnavailableV1,
  AppVisibilityV1,
} from "@karst/authoring-surface/app-tools-contract";
import type {
  HelmActionV1,
  HelmAppCursorV1,
  HelmAppRequestV1,
  HelmMessageAppV1,
} from "@karst/chat/protocol";

import { appDetachedV1, appRequestRefusedV1, type AppDetachedV1 } from "./app-request-result.js";
import type { DocumentCarriers } from "./gateway/carriers.js";

/** A request's time limit from when it opens; an act adds {@link APP_STEP_DEADLINE_MS} a step. */
export const APP_REQUEST_DEADLINE_MS = 60_000;
export const APP_STEP_DEADLINE_MS = 6_000;
/** How long a request whose document's carrier ended waits for that document or its successor. */
export const APP_REPLACEMENT_WAIT_MS = 10_000;
/** Observations a conversation keeps, newest last ({@link keptAppObservations}). */
export const APP_OBSERVATIONS_KEPT = 4;

/**
 * Who sent the message a turn began with: the document, the tab its carrier named (none with
 * `sessionStorage` blocked), and what the message said of the app.
 */
export type AppSenderV1 = HelmMessageAppV1 & {
  readonly clientId: string;
  readonly tabId?: string;
};

/** The sender of a message command from `clientId`, whose carrier named `tabId`. */
export function appSenderOf(
  clientId: string,
  tabId: string | undefined,
  message: HelmMessageAppV1,
): AppSenderV1 {
  return Object.freeze({
    clientId,
    ...(tabId === undefined ? {} : { tabId }),
    ...(message.appUse === false ? { appUse: false as const } : {}),
    ...(message.noApp === true ? { noApp: true as const } : {}),
  });
}

/** A stored sender read back; throws `TypeError` for anything else. */
export function ownAppSenderV1(value: unknown): AppSenderV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("app sender is not a record");
  const { clientId, tabId, appUse, noApp, ...rest } = value as Record<string, unknown>;
  const id = (item: unknown) => typeof item === "string" && item.length > 0 && item.length <= 256;
  if (
    Object.keys(rest).length > 0 ||
    !id(clientId) ||
    (tabId !== undefined && !id(tabId)) ||
    (appUse !== undefined && appUse !== false) ||
    (noApp !== undefined && noApp !== true)
  )
    throw new TypeError("app sender is invalid");
  return appSenderOf(clientId as string, tabId as string | undefined, {
    ...(appUse === false ? { appUse } : {}),
    ...(noApp === true ? { noApp } : {}),
  });
}

/**
 * An observation a conversation keeps: the id the host minted for it, the document that captured
 * it and that document's own token for it. An `app_act` names `snapshotId`; the host sends `token`
 * to `clientId`. In memory only.
 */
export interface AppObservationV1 {
  readonly snapshotId: string;
  readonly token: string;
  readonly clientId: string;
}

/** `kept` with `observation` added, cut to the newest {@link APP_OBSERVATIONS_KEPT}. */
export function keptAppObservations(
  kept: readonly AppObservationV1[],
  observation: AppObservationV1,
): readonly AppObservationV1[] {
  return Object.freeze([...kept, observation].slice(-APP_OBSERVATIONS_KEPT));
}

export type AppRequestActionV1 = Extract<
  HelmActionV1,
  { readonly type: "app-request-opened" | "app-request-closed" }
>;

/** What a registry step asks of its host. */
export type AppRequestEffect =
  /** Publish `action` into the conversation's state. */
  | {
      readonly kind: "publish";
      readonly conversationId: string;
      readonly action: AppRequestActionV1;
    }
  /** Answer the call `requestId`. */
  | { readonly kind: "answer"; readonly requestId: string; readonly result: AppRequestResultV1 };

/** What the registry reads of a conversation when a request opens or is retargeted. */
export interface AppRequestFacts {
  /** The conversation's counted pages: its subscribed clients on the gateway's feed. */
  pages(conversationId: string): ReadonlySet<string>;
  /** The newest `serving` cursor of the conversation's render-evidence record, if it has one. */
  cursor(conversationId: string): HelmAppCursorV1 | undefined;
  /**
   * The gateway's record of its documents' carriers, read whenever a document or a tab is
   * looked up. The registry is told only when a carrier of a document that reached Helm opens or
   * ends ({@link AppRequests.carrierOpened}, {@link AppRequests.carrierEnded}).
   */
  readonly carriers: DocumentCarriers;
}

/**
 * One tool call. `sender` is the turn's when the call arrived; undefined when the turn has none.
 * `token` (an act that names a `snapshotId`): the document's token of that observation, or
 * `APP_UNKNOWN_OBSERVATION_TOKEN` when the conversation no longer keeps it, which the document
 * refuses `target-stale`.
 */
export interface AppRequestCall {
  readonly requestId: string;
  readonly conversationId: string;
  readonly request: AppRequestV1;
  readonly sender: AppSenderV1 | undefined;
  readonly token?: string;
}

/**
 * The target document's `app_result`, its snapshot already received and rendered by the host:
 * an observation, or why there is none: the document's own token, or that the service did not take
 * its snapshot (`detail`: what the receipt said) or had no agent to keep it. An observation says
 * whether the person's input ended the run (`interrupted`) and whether it was captured unsettled.
 */
export type AppRequestAnswer = {
  readonly visibility: AppVisibilityV1;
  readonly steps?: readonly AppStepResultV1[];
} & (
  | {
      readonly release: AppReleaseV1;
      readonly page: PageContextToolResultV1;
      readonly interrupted?: true;
      readonly settled?: false;
      readonly pending?: readonly AppSettlePendingV1[];
    }
  | {
      readonly unavailable: AppUnavailableV1 | "snapshot-unread" | "agent-stopped";
      readonly detail?: string;
    }
);

interface OpenRequest {
  readonly requestId: string;
  readonly conversationId: string;
  readonly asked: AppRequestV1;
  /** An act's observation token, as the call carried it. */
  readonly token: string | undefined;
  /** An act: the step its document last said it started (`app_step`), and the outcomes before it. */
  running: { readonly index: number; readonly done: readonly AppStepResultV1[] } | undefined;
  /** What the target runs: the asked kind, or `observe` once another document took it over. */
  kind: AppRequestKindV1;
  /** The target document. */
  clientId: string;
  /** The target's tab; undefined when its carrier named none, so no successor can be followed. */
  readonly tabId: string | undefined;
  /** The address of the first `app_started`. */
  from: string | undefined;
  deadline: number;
  /** While the target's carrier is down: when the wait for it or its successor ends. */
  waitUntil: number | undefined;
  /** How many documents had connected when the target's carrier last ended: its successor is a later one. */
  endedAt: number;
  /** Another document of the tab took the request over. */
  replaced: boolean;
  /** The target's latest `app_started` said `hidden`. */
  hidden: boolean;
}

export class AppRequests {
  /** The open request of each conversation. */
  private readonly open = new Map<string, OpenRequest>();
  /** Each conversation's calls behind its open request, oldest first. */
  private readonly waiting = new Map<string, AppRequestCall[]>();

  /** `deadlineMs`: a request's time limit, read when it opens; a test shortens it. */
  constructor(
    private readonly facts: AppRequestFacts,
    private readonly deadlineMs: () => number = () => APP_REQUEST_DEADLINE_MS,
  ) {}

  /** The tab the document's open carrier named. */
  tabOf(clientId: string): string | undefined {
    const carrier = this.facts.carriers.of(clientId);
    return carrier?.open === true ? carrier.tabId : undefined;
  }

  /**
   * The tab the document's latest carrier named, also after that carrier ended: what a document
   * posts as it goes away (`pagehide`) can arrive then.
   */
  lastTabOf(clientId: string): string | undefined {
    return this.facts.carriers.of(clientId)?.tabId;
  }

  /** A document opened its carrier; the record already holds it. */
  carrierOpened(clientId: string, now: number): AppRequestEffect[] {
    const effects: AppRequestEffect[] = [];
    for (const request of [...this.open.values()]) {
      // The same document reopened its carrier: the request continues.
      if (request.clientId === clientId) request.waitUntil = undefined;
      else effects.push(...this.follow(request, now));
    }
    return effects;
  }

  /**
   * The document's carrier ended, or the gateway forgot the document. Not a document ending: it
   * may open another. A request it runs waits for it or its successor.
   */
  carrierEnded(clientId: string, now: number): AppRequestEffect[] {
    for (const request of this.open.values()) {
      if (request.clientId !== clientId || request.waitUntil !== undefined) continue;
      request.waitUntil = now + APP_REPLACEMENT_WAIT_MS;
      request.endedAt = this.facts.carriers.connected();
    }
    // Nothing follows yet: a successor is a document that connects after this end.
    return [];
  }

  /** The conversation's counted pages changed. */
  pagesChanged(conversationId: string, now: number): AppRequestEffect[] {
    const request = this.open.get(conversationId);
    return request === undefined ? [] : this.follow(request, now);
  }

  /** A tool call: it opens, waits behind its conversation's open request, or is refused. */
  ask(call: AppRequestCall, now: number): AppRequestEffect[] {
    if (!this.open.has(call.conversationId)) return this.begin(call, now);
    const queue = this.waiting.get(call.conversationId) ?? [];
    queue.push(call);
    this.waiting.set(call.conversationId, queue);
    return [];
  }

  /** The call's signal: its request closes `cancelled`, or it leaves its conversation's queue. */
  cancel(conversationId: string, requestId: string, now: number): AppRequestEffect[] {
    const cancelled = (kind: AppRequestKindV1, request?: OpenRequest) =>
      appRequestRefusedV1(
        kind,
        "app-timeout",
        "The call was cancelled before the tab answered.",
        request === undefined ? {} : carried(request),
      );
    const request = this.open.get(conversationId);
    if (request?.requestId === requestId)
      return this.end(request, "cancelled", cancelled(request.asked.kind, request), now);
    const queue = this.waiting.get(conversationId) ?? [];
    const at = queue.findIndex((call) => call.requestId === requestId);
    if (at < 0) return [];
    const [call] = queue.splice(at, 1);
    if (queue.length === 0) this.waiting.delete(conversationId);
    return [{ kind: "answer", requestId, result: cancelled(call!.request.kind) }];
  }

  /** Every open and waiting call ends as cancelled: the service is closing. */
  close(now: number): AppRequestEffect[] {
    const effects: AppRequestEffect[] = [];
    for (const [conversationId, queue] of [...this.waiting])
      for (const call of [...queue])
        effects.push(...this.cancel(conversationId, call.requestId, now));
    for (const request of [...this.open.values()])
      effects.push(...this.cancel(request.conversationId, request.requestId, now));
    return effects;
  }

  /**
   * Whether `requestId` is the conversation's open request and `clientId` its target: the only
   * document whose `app_started`, `app_result` and `app_stop` count. `started`: it also sent
   * `app_started`, which a result needs.
   */
  expects(conversationId: string, requestId: string, clientId: string, started = false): boolean {
    const request = this.targeted(conversationId, requestId, clientId);
    return request !== undefined && (!started || request.from !== undefined);
  }

  /**
   * `app_started`: the first one's address is the request's `from`, the latest one's `visibility`
   * what is known of the tab if its document goes away. False when not expected.
   */
  started(
    conversationId: string,
    requestId: string,
    clientId: string,
    from: string,
    visibility: AppVisibilityV1,
  ): boolean {
    const request = this.targeted(conversationId, requestId, clientId);
    if (request === undefined) return false;
    request.from ??= from;
    request.hidden = visibility === "hidden";
    return true;
  }

  /**
   * `app_step`: the act's document starts step `index`, the earlier ones having ended as `done`.
   * False when not expected: no open act of this document that started, or no such step.
   */
  step(
    conversationId: string,
    requestId: string,
    clientId: string,
    index: number,
    done: readonly AppStepResultV1[],
  ): boolean {
    const request = this.targeted(conversationId, requestId, clientId);
    if (
      request?.from === undefined ||
      request.kind !== "act" ||
      request.asked.kind !== "act" ||
      index >= request.asked.steps.length ||
      done.length !== index
    )
      return false;
    request.running = { index, done };
    return true;
  }

  /**
   * `app_stop`: the request ends `stopped-by-user`, and so does every call of the conversation
   * waiting behind it. Undefined when not expected.
   */
  stop(
    conversationId: string,
    requestId: string,
    clientId: string,
    now: number,
  ): AppRequestEffect[] | undefined {
    const request = this.targeted(conversationId, requestId, clientId);
    if (request === undefined) return undefined;
    const waiting = this.dismiss(conversationId, "stopped-by-user");
    return [
      ...this.end(
        request,
        "stopped-by-user",
        appRequestRefusedV1(request.asked.kind, "stopped-by-user", undefined, carried(request)),
        now,
      ),
      ...waiting,
    ];
  }

  /**
   * `app_result`: the call answers the observation, `document-replaced` when another document took
   * the request over (with the replaced document's steps), `interrupted-by-user` when the person's
   * input ended the run (and the conversation's waiting calls with it), or `app-detached` with why
   * there is no observation. Undefined when not expected, or before `app_started`.
   */
  result(
    conversationId: string,
    requestId: string,
    clientId: string,
    answer: AppRequestAnswer,
    now: number,
  ): AppRequestEffect[] | undefined {
    const request = this.targeted(conversationId, requestId, clientId);
    if (request === undefined || request.from === undefined) return undefined;
    const act = request.asked.kind === "act";
    // A successor observed, or a document that failed without its steps: the steps are what the
    // act's document reported before each step.
    const ran: ReturnType<typeof ranOf> =
      request.replaced || answer.steps === undefined || !act
        ? ranOf(request)
        : { steps: answer.steps };
    if ("unavailable" in answer)
      return this.end(
        request,
        "app-detached",
        appDetachedV1(
          request.asked.kind,
          answer.unavailable,
          {
            from: request.from,
            ...(answer.visibility === "hidden" ? { visibility: "hidden" as const } : {}),
            ...ran,
          },
          answer.detail,
        ),
        now,
      );
    const ended = request.replaced
      ? "document-replaced"
      : answer.interrupted === true && act
        ? "interrupted-by-user"
        : "completed";
    // Before the end opens the next call: none of them runs.
    const waiting =
      ended === "interrupted-by-user" ? this.dismiss(conversationId, "interrupted-by-user") : [];
    return [
      ...this.end(
        request,
        ended,
        Object.freeze({
          outcome: "ok",
          ended,
          from: request.from,
          ...(answer.release === "current" ? {} : { release: answer.release }),
          ...(answer.visibility === "hidden" ? { visibility: "hidden" as const } : {}),
          page: answer.page,
          ...(answer.settled === false && answer.pending !== undefined
            ? { settled: false as const, pending: answer.pending }
            : {}),
          ...ran,
        }),
        now,
      ),
      ...waiting,
    ];
  }

  /** When {@link tick} next has something to do; undefined with no open request. */
  due(): number | undefined {
    let due: number | undefined;
    for (const request of this.open.values()) {
      const at = Math.min(request.deadline, request.waitUntil ?? Infinity);
      if (due === undefined || at < due) due = at;
    }
    return due;
  }

  /** The time passed: requests past their wait or their deadline end. */
  tick(now: number): AppRequestEffect[] {
    const effects: AppRequestEffect[] = [];
    for (const request of [...this.open.values()]) {
      if (request.waitUntil !== undefined && now >= request.waitUntil) {
        // The last look: a successor that subscribed before it joined the feed changed no page set.
        const followed = this.follow(request, now);
        effects.push(
          ...(followed.length > 0
            ? followed
            : this.end(
                request,
                "app-detached",
                appDetachedV1(
                  request.asked.kind,
                  request.hidden ? "document-gone-hidden" : "document-gone",
                  carried(request),
                ),
                now,
              )),
        );
      } else if (now >= request.deadline) {
        effects.push(
          ...this.end(
            request,
            "app-timeout",
            appRequestRefusedV1(request.asked.kind, "app-timeout", undefined, carried(request)),
            now,
          ),
        );
      }
    }
    return effects;
  }

  private targeted(
    conversationId: string,
    requestId: string,
    clientId: string,
  ): OpenRequest | undefined {
    const request = this.open.get(conversationId);
    return request?.requestId === requestId && request.clientId === clientId ? request : undefined;
  }

  /**
   * Whether a request of the conversation from `sender` would find a document to run in now: what
   * opening checks before `tab-busy`, which a busy tab's next request does not meet.
   */
  canRun(conversationId: string, sender: AppSenderV1 | undefined): boolean {
    return typeof this.targetOf(conversationId, sender) === "object";
  }

  /**
   * The document a request of the conversation from `sender` targets, with its tab: the sender's
   * while it is a counted page, else its tab's newest document when that is one, else the sender's
   * while its carrier is down (`endedAt`, as the carrier record has it): its document may open it
   * again, and the request waits for it as one whose target's carrier ends does. Otherwise why none.
   */
  private targetOf(
    conversationId: string,
    sender: AppSenderV1 | undefined,
  ):
    | { readonly clientId: string; readonly tabId: string | undefined; readonly endedAt?: number }
    | AppDetachedV1
    | "app-use-off" {
    if (sender === undefined) return "no-sender";
    if (sender.appUse === false) return "app-use-off";
    if (sender.noApp === true) return "no-app-page";
    const pages = this.facts.pages(conversationId);
    const clientId = [
      sender.clientId,
      sender.tabId === undefined ? undefined : this.facts.carriers.newest(sender.tabId),
    ].find((id) => id !== undefined && pages.has(id));
    if (clientId !== undefined) return { clientId, tabId: this.tabOf(clientId) ?? sender.tabId };
    const carrier = this.facts.carriers.of(sender.clientId);
    if (carrier?.endedAt === undefined) return "no-page";
    return {
      clientId: sender.clientId,
      tabId: carrier.tabId ?? sender.tabId,
      endedAt: carrier.endedAt,
    };
  }

  /** Opens `call`, or answers why it cannot open. */
  private begin(call: AppRequestCall, now: number): AppRequestEffect[] {
    const { requestId, conversationId, request: asked, sender, token } = call;
    const answer = (result: AppRequestResultV1): AppRequestEffect[] => [
      { kind: "answer", requestId, result },
    ];
    const found = this.targetOf(conversationId, sender);
    if (found === "app-use-off") return answer(appRequestRefusedV1(asked.kind, "app-use-off"));
    if (typeof found === "string") return answer(appDetachedV1(asked.kind, found));
    const { clientId: target, tabId, endedAt } = found;
    for (const other of this.open.values())
      if (other.clientId === target || (tabId !== undefined && other.tabId === tabId))
        return answer(appRequestRefusedV1(asked.kind, "tab-busy"));
    const request: OpenRequest = {
      requestId,
      conversationId,
      asked,
      token,
      running: undefined,
      kind: asked.kind,
      clientId: target,
      tabId,
      from: undefined,
      deadline:
        now +
        this.deadlineMs() +
        (asked.kind === "act" ? asked.steps.length * APP_STEP_DEADLINE_MS : 0),
      waitUntil: endedAt === undefined ? undefined : now + APP_REPLACEMENT_WAIT_MS,
      endedAt: endedAt ?? 0,
      replaced: false,
      hidden: false,
    };
    this.open.set(conversationId, request);
    return [this.opened(request)];
  }

  /** The action that opens `request` for its target, or names its new target. */
  private opened(request: OpenRequest): AppRequestEffect {
    const { requestId, conversationId, clientId, kind, asked } = request;
    const cursor = this.facts.cursor(conversationId);
    const wire: HelmAppRequestV1 = {
      requestId,
      clientId,
      kind,
      // A document that took the request over keeps the call's intent.
      intent: asked.intent,
      // A document that took the request over observes where it is.
      ...(asked.kind === "observe" && asked.route !== undefined && !request.replaced
        ? { route: asked.route }
        : {}),
      ...(cursor === undefined ? {} : { cursor: { epoch: cursor.epoch, seq: cursor.seq } }),
      ...(asked.rowsWritten === true ? { rowsWritten: true } : {}),
      ...(kind === "act" && asked.kind === "act"
        ? {
            ...(request.token === undefined ? {} : { token: request.token }),
            steps: asked.steps,
            ...(asked.recordedSteps === undefined ? {} : { recordedSteps: asked.recordedSteps }),
          }
        : {}),
    };
    return {
      kind: "publish",
      conversationId,
      action: { type: "app-request-opened", request: wire },
    };
  }

  /**
   * A request whose target's carrier is down goes to the tab's newest document once that is
   * another one, first connected after the target's carrier ended and is a counted page of the
   * conversation: as an observation, with its own deadline. A document that had connected before
   * shares the tab id without replacing the target (a duplicated tab).
   */
  private follow(request: OpenRequest, now: number): AppRequestEffect[] {
    if (request.waitUntil === undefined || request.tabId === undefined) return [];
    const { carriers } = this.facts;
    const successor = carriers.newest(request.tabId);
    if (
      successor === undefined ||
      successor === request.clientId ||
      carriers.of(successor)!.order <= request.endedAt ||
      !this.facts.pages(request.conversationId).has(successor)
    )
      return [];
    request.clientId = successor;
    request.kind = "observe";
    request.replaced = true;
    request.waitUntil = undefined;
    request.deadline = now + this.deadlineMs();
    return [this.opened(request)];
  }

  /**
   * Answers every waiting call of the conversation refused `reason`, and none of them opens: an
   * ending the person caused (Stop, their input in the app) ends the calls behind it too.
   */
  private dismiss(
    conversationId: string,
    reason: Exclude<AppRequestRefusalV1, "app-detached">,
  ): AppRequestEffect[] {
    const queue = this.waiting.get(conversationId) ?? [];
    this.waiting.delete(conversationId);
    return queue.map((call) => ({
      kind: "answer",
      requestId: call.requestId,
      result: appRequestRefusedV1(call.request.kind, reason),
    }));
  }

  /**
   * Closes `request` with the step outcomes its result carries, answers its call and opens the
   * conversation's next waiting call.
   */
  private end(
    request: OpenRequest,
    reason: AppRequestCloseReasonV1,
    result: AppRequestResultV1,
    now: number,
  ): AppRequestEffect[] {
    const { requestId, conversationId } = request;
    const { steps } = result;
    this.open.delete(conversationId);
    const effects: AppRequestEffect[] = [
      {
        kind: "publish",
        conversationId,
        action: {
          type: "app-request-closed",
          requestId,
          reason,
          ...(steps === undefined ? {} : { steps }),
        },
      },
      { kind: "answer", requestId, result },
    ];
    const queue = this.waiting.get(conversationId);
    while (queue !== undefined && queue.length > 0 && !this.open.has(conversationId))
      effects.push(...this.begin(queue.shift()!, now));
    if (queue?.length === 0) this.waiting.delete(conversationId);
    return effects;
  }
}

/**
 * What an act's document reported of its steps (`app_step`): the outcomes before the step it
 * started, and that step's index. Nothing before its first step.
 */
function ranOf(request: OpenRequest): {
  readonly steps?: readonly AppStepResultV1[];
  readonly stepRunning?: number;
} {
  const { running } = request;
  return running === undefined ? {} : { steps: running.done, stepRunning: running.index };
}

/**
 * What an opened request knows for a refused result: its `from`, that its tab was hidden, and an
 * act's steps as its document reported them.
 */
function carried(request: OpenRequest): {
  readonly from?: string;
  readonly visibility?: "hidden";
  readonly steps?: readonly AppStepResultV1[];
  readonly stepRunning?: number;
} {
  return {
    ...(request.from === undefined ? {} : { from: request.from }),
    ...(request.hidden ? { visibility: "hidden" as const } : {}),
    ...ranOf(request),
  };
}

/** The registry on the service's clock. */
export interface AppRequestDriver {
  /** Carries out what a registry step returned, then arms the wake for its next deadline. */
  apply(effects: readonly AppRequestEffect[]): void;
  /** One tool call, answered with its result; `signal` cancels it. */
  call(asked: Omit<AppRequestCall, "requestId">, signal?: AbortSignal): Promise<AppRequestResultV1>;
  /** Cancels every call and the wake. */
  close(): void;
}

/**
 * Runs `registry` on the service's clock: `publish` receives each action for its conversation, a
 * call's promise its answer, and one timer wakes the registry at its next deadline.
 */
export function driveAppRequests(
  registry: AppRequests,
  publish: (conversationId: string, action: AppRequestActionV1) => void,
): AppRequestDriver {
  const calls = new Map<string, (result: AppRequestResultV1) => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const apply = (effects: readonly AppRequestEffect[]): void => {
    for (const effect of effects) {
      if (effect.kind === "publish") publish(effect.conversationId, effect.action);
      else {
        const answer = calls.get(effect.requestId);
        calls.delete(effect.requestId);
        answer?.(effect.result);
      }
    }
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const due = registry.due();
    if (due === undefined || closed) return;
    timer = setTimeout(
      () => {
        timer = undefined;
        apply(registry.tick(Date.now()));
      },
      Math.max(0, due - Date.now()),
    );
    timer.unref?.();
  };
  return {
    apply,
    call(asked, signal) {
      const requestId = `app_${randomToken(12, "base64url")}`;
      if (closed || signal?.aborted === true)
        return Promise.resolve(
          appRequestRefusedV1(
            asked.request.kind,
            "app-timeout",
            "The call was cancelled before the tab answered.",
          ),
        );
      return new Promise((resolve) => {
        const aborted = () => apply(registry.cancel(asked.conversationId, requestId, Date.now()));
        calls.set(requestId, (result) => {
          signal?.removeEventListener("abort", aborted);
          resolve(result);
        });
        signal?.addEventListener("abort", aborted, { once: true });
        apply(registry.ask({ ...asked, requestId }, Date.now()));
      });
    },
    close() {
      closed = true;
      apply(registry.close(Date.now()));
    },
  };
}
