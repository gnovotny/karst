// The document's app executor: it runs the open app requests (`HelmState.appRequests`) that name
// this document, the browser half of `app_observe` and `app_act`.
//
// One per document, created with the page's conversation channel and owned by no chat view: the
// channel hands it every change of every conversation the document is subscribed to. A request is
// state, not an event, so the executor runs each request id once and treats a request that left the
// state (or names another document) as closed.
//
// An observation, in order: tell the host the run began and where the tab is (`app_started`); show
// the frame with the request's intent; open the request's route; wait for the request's release;
// wait until the document is settled; capture; answer (`app_result`). Everything it needs of the shell comes through the page
// port (`PAGE_PORT`, `./page-channel`). A command lost in transport is posted once more: the host
// would otherwise hold the request, and the tab busy, until its deadline.
//
// An act runs its steps between the release wait and the capture, through the page driver
// (`@karst/client-runtime/page-driver`): its handles only against the observation its token names,
// which must be this document's latest, its names against the page as each step finds it, and once
// the app settled (a fence lifted); each step announced to the host first (`app_step`), checked,
// pointed at by the agent cursor with a label saying what it does (`appStepLabel`), run, and waited
// on until the app settles, which also answers whether the app was seen reacting to it; the list
// stops at the first step that does not run, and before the next step once the person pressed a
// pointer or a key in the app. In a
// replay, a step the recording refused (`recordedSteps`) is not run: its recorded result, marked
// `replayed`, is its outcome, so a click that failed in the recording does nothing here either.

import {
  APP_ROUTE_MAX_CHARS,
  APP_STALE_LIST_DETAIL,
  APP_STEP_DETAIL_MAX_CHARS,
  APP_STEP_UNSETTLED_FIRST_NAME_DETAIL,
  APP_STEP_UNSETTLED_NAME_DETAIL,
  type AppReleaseV1,
  type AppSettlePendingV1,
  type AppStepResultV1,
  type AppStepV1,
  type AppUnavailableV1,
  type AppVisibilityV1,
} from "@karst/authoring-surface/app-tools-contract";
import type { PageContextSnapshotV1, PageTargetRoleV1 } from "@karst/atlas";
import {
  PAGE_REACTING_STEPS,
  createPageDriver,
  findPageTargetsV1,
  pageAtRest,
  pageTargetName,
  pageTargetNameKept,
  revealPageTarget,
  settlePage,
  watchPageInterruption,
  type PageReactionRequest,
  type PageSettleResult,
  type PageStep,
  type PageStepResult,
} from "@karst/client-runtime/page-driver";

import type { HelmCommandResult } from "./binding";
import type { PagePort, PagePortCursor } from "./page-channel";
import {
  NO_RUNNING_APPLICATION_REASON,
  PROJECT_VERSION_ATTRIBUTE,
  capturePageContext,
} from "./page-picks";
import type { HelmAppRequestV1, HelmAppResultCommandV1, HelmCommandV1 } from "./protocol";
import type { HelmState } from "./state";

/**
 * The longest a document waits for a request's release before it captures. The twin of
 * `RENDER_EVIDENCE_WAIT_MS` (`project-service/src/render-evidence.ts`), which chat cannot import:
 * the two change together.
 */
export const APP_RELEASE_WAIT_MS = 2_000;
/** The longest a document waits to settle before it captures what it shows. */
export const APP_SETTLE_MAX_MS = 5_000;
/** How often the settle wait looks again at what no wake reports: the fence, a route attempt, the address. */
export const APP_SETTLE_POLL_MS = 50;
/** The longest an answer waits for the host to have the page events recorded before it. */
export const APP_EVENTS_WAIT_MS = 1_000;
/**
 * How long the executor keeps its subscription after a conversation's turn stopped running with no
 * request open. An automatic continuation round starts moments after its turn settles, and the
 * state is idle in between: a document released then would be no page of the conversation when the
 * round calls, although the round keeps the turn's sender.
 */
export const APP_HOLD_LINGER_MS = 5_000;
/**
 * How long the frame stays after a run ends while the conversation's turn runs. The model's next
 * app call usually arrives within a few seconds; the next run takes the frame over, so successive
 * calls do not flash it off and on. The turn stopping, the frame's Stop and the person's own input
 * during an act hide it at once.
 */
export const APP_FRAME_LINGER_MS = 3_000;
/** How long a step's target is highlighted before the step acts on it, so a person can follow. */
export const APP_STEP_HIGHLIGHT_MS = 300;
/**
 * How many times in all a name step looks up its target when the page driver refuses the one found
 * `target-stale` (gone before it acted: a ticking view re-renders it), as a Playwright locator does.
 */
export const APP_STEP_STALE_LOOKUPS = 3;
/** The most characters of a target's name, or a `select` option, a step label quotes. */
const APP_STEP_LABEL_NAME_MAX_CHARS = 40;
/** The most characters of a `navigate` route a step label shows. */
const APP_STEP_LABEL_ROUTE_MAX_CHARS = 80;

/** `text` cut to `max` code points, an ellipsis as the last when longer. */
function clipped(text: string, max: number): string {
  if (text.length <= max) return text;
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}

/**
 * What the agent cursor's tooltip says of a step before it acts: its verb and the target's
 * accessible name from the observation (`name`; none or empty drops the quoted part). A `fill`
 * never shows its text.
 */
export function appStepLabel(step: AppStepV1, name: string | undefined): string {
  const quoted =
    name === undefined || name === "" ? "" : ` "${clipped(name, APP_STEP_LABEL_NAME_MAX_CHARS)}"`;
  switch (step.kind) {
    case "click":
      return `Clicking${quoted}`;
    case "hover":
      return `Pointing at${quoted}`;
    case "submit":
      return `Submitting${quoted}`;
    case "scroll":
      return `Scrolling to${quoted}`;
    case "fill":
      return `Typing in${quoted}`;
    case "select":
      return `Choosing "${clipped(step.option, APP_STEP_LABEL_NAME_MAX_CHARS)}"${
        quoted === "" ? "" : ` in${quoted}`
      }`;
    case "check":
      return `${step.checked ? "Checking" : "Unchecking"}${quoted}`;
    case "press":
      return `Pressing ${step.key === " " ? "Space" : step.key}${quoted === "" ? "" : ` in${quoted}`}`;
    case "navigate":
      return `Opening ${clipped(step.route, APP_STEP_LABEL_ROUTE_MAX_CHARS)}`;
    case "back":
      return "Going back";
    case "forward":
      return "Going forward";
  }
}

/**
 * What an act's run needs of its document: by default the page driver over the app mount, its
 * settle wait on the page port and its watch for the person's own input.
 */
export interface AppStepDriver {
  /** Scrolls `target` into view; answers the element the agent cursor points at. */
  reveal(target: Element): Element;
  /** The step's checks short of its click point; null when it may run. Moves nothing. */
  check(step: PageStep): PageStepResult | null;
  /** Whether the app is at rest now (`pageAtRest`): asked right before `run`, nothing between. */
  atRest(): Promise<boolean>;
  /** Runs the step; with `reaction`, the next `settle` answers whether the app reacted to it. */
  run(step: PageStep, reaction?: PageReactionRequest): PageStepResult;
  /** Ends a hover step's effect. */
  clearHover(): void;
  /**
   * Waits after a step until the app is at rest (after a navigation, also `arrived`), within the
   * driver's bound, taking the step's reaction watch (`reacted`); then puts back the user's focus
   * outside the app that the app took meanwhile, unless the user's own input in the app came since
   * the previous settle (any, not only an interrupting one).
   */
  settle(arrived?: () => boolean): Promise<PageSettleResult>;
  /** Whether the person's acting input in the app (`isPageActInterruption`) came since the driver was made. */
  interrupted(): boolean;
  /** Ends the hover, a reaction watch no settle took, and the interruption watch. */
  dispose(): void;
}

function pageStepDriver(mount: Element, port: PagePort): AppStepDriver {
  const driver = createPageDriver(mount);
  const watch = watchPageInterruption(mount);
  const whenIdle = (wake: () => void) => port.whenIdle(wake);
  const routeAttemptOpen = () => port.routeAttemptOpen();
  return {
    reveal: revealPageTarget,
    check: (step) => driver.check(step),
    atRest: () => pageAtRest({ whenIdle, routeAttemptOpen }),
    run: (step, reaction) => driver.run(step, reaction),
    clearHover: () => driver.clearHover(),
    settle: async (arrived) => {
      const reaction = driver.takeReaction();
      const result = await settlePage({
        mount,
        whenIdle,
        routeAttemptOpen,
        fenced: () => port.fenced(),
        ...(arrived === undefined ? {} : { arrived }),
        ...(reaction === undefined ? {} : { reaction }),
      });
      if (!watch.takeTouched()) driver.restoreFocus();
      return result;
    },
    interrupted: () => watch.interrupted(),
    dispose() {
      driver.dispose();
      watch.dispose();
    },
  };
}

/** A refusal's `detail` naming the element at a covered target's click point: tag, id, classes, text. */
function coveringDetail(element: Element): string {
  const id = element.id === "" ? "" : `#${element.id}`;
  const classes = Array.from(element.classList)
    .slice(0, 3)
    .map((name) => `.${name}`)
    .join("");
  const role = element.getAttribute("role");
  const text = (element.getAttribute("aria-label") ?? element.textContent ?? "")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 160);
  return `covered by ${element.localName}${id}${classes}${role === null ? "" : ` role=${role}`}${
    text === "" ? "" : ` "${text}"`
  }`.slice(0, APP_STEP_DETAIL_MAX_CHARS);
}

/** What a `name` step names its target by (`AppStepTargetV1`). */
interface NamedTarget {
  readonly name: string;
  readonly role?: PageTargetRoleV1;
}

/** A `target-not-found` refusal's `detail`, its next step last. */
function notFoundDetail({ name, role }: NamedTarget): string {
  const next = " Take the name from this result's page.targets.";
  const said = `No target on the page is named ${JSON.stringify(name)}${
    role === undefined ? "" : ` with role ${role}`
  }.`;
  return said.length + next.length <= APP_STEP_DETAIL_MAX_CHARS
    ? `${said}${next}`
    : `${said.slice(0, APP_STEP_DETAIL_MAX_CHARS - next.length - 1)}…${next}`;
}

/**
 * A `target-ambiguous` refusal's `detail`: how many targets the name matched and, given the
 * capture the result carries, each match as that observation's target row begins (handle, role,
 * input type, name), so each handle listed names a matched element in the result's observation.
 * A match the capture does not list is counted, not listed, as are the rows past the bound.
 */
function ambiguousDetail(
  matched: readonly Element[],
  captured?: {
    readonly handles: ReadonlyMap<number, Element>;
    readonly snapshot: PageContextSnapshotV1;
  },
): string {
  const head = `${String(matched.length)} targets have this name`;
  if (captured === undefined) return `${head}.`;
  const handleOf = new Map(Array.from(captured.handles, ([t, element]) => [element, t] as const));
  const rowOf = new Map(captured.snapshot.targets.map((row) => [row.t, row] as const));
  const rows: string[] = [];
  for (const element of matched) {
    const row = rowOf.get(handleOf.get(element) ?? -1);
    if (row !== undefined)
      rows.push(
        [String(row.t), row.role, ...(row.type === undefined ? [] : [row.type])].join(" ") +
          ` ${JSON.stringify(row.name ?? "")}`,
      );
  }
  if (rows.length === 0) return `${head}; none is in this result's observation.`;
  const prefix = `${head}: `;
  const parts = (count: number) => {
    const more = matched.length - count;
    const suffix = `${more === 0 ? "" : `; ${String(more)} more not listed`}. Act on one by its t with this result's snapshotId.`;
    return { listed: rows.slice(0, count).join("; "), suffix };
  };
  const fits = ({ listed, suffix }: ReturnType<typeof parts>) =>
    prefix.length + listed.length + suffix.length <= APP_STEP_DETAIL_MAX_CHARS;
  let count = rows.length;
  while (count > 1 && !fits(parts(count))) count -= 1;
  const { listed, suffix } = parts(count);
  // One row alone can overflow (a name of quotes, escaped): it is cut, never the sentence after it.
  const room = APP_STEP_DETAIL_MAX_CHARS - prefix.length - suffix.length;
  return `${prefix}${listed.length <= room ? listed : `${listed.slice(0, room - 1)}…`}${suffix}`;
}

export interface AppExecutorOptions {
  /** This document's gateway client id, as the page's channel sends it; null while it has none. */
  readonly clientId: () => string | null;
  /** The document's page port; undefined on a page whose shell installed none. */
  readonly port: () => PagePort | undefined;
  readonly document: () => Document;
  /** Posts one command to a conversation. Never rejects. */
  readonly command: (conversationId: string, command: HelmCommandV1) => Promise<HelmCommandResult>;
  /** Takes the executor's own subscription to a conversation; the answer releases it. */
  readonly hold: (conversationId: string) => () => void;
  /** The act's driver over the app mount; the page driver's when absent. */
  readonly driver?: (mount: Element, port: PagePort) => AppStepDriver;
}

export interface AppExecutor {
  /**
   * A subscribed conversation changed: starts its open requests that name this document and were
   * not run, ends the runs whose request closed, and releases the executor's subscription
   * `APP_HOLD_LINGER_MS` after the conversation's turn stopped running.
   */
  observe(conversationId: string, state: HelmState | null): void;
  /**
   * How many conversations the document's chat is subscribed to. With none left the document
   * stops reporting its page events (`PagePort.reportEvents`); it starts at the first state a
   * subscribed conversation delivers, when the host holds the subscription.
   */
  subscriptions(count: number): void;
  /**
   * The element a target's handle names: `token` is the token of this document's latest
   * observation and `t` a handle of its targets. Undefined for any other token (a newer
   * observation replaced the handle map, and a new document starts without one) and for a handle
   * that observation did not assign.
   */
  target(token: string, t: number): Element | undefined;
}

interface Run {
  readonly conversationId: string;
  readonly request: HelmAppRequestV1;
  /** Closed in the state, stopped from the frame, or answered: the run sends nothing more. */
  ended: boolean;
  /** Ends the wait the run is in. */
  wake: (() => void) | undefined;
  /** An act's driver while its steps' effects last: disposed when the run ends. */
  drive: AppStepDriver | undefined;
  /** An act's step outcomes so far, also for an answer that fails. */
  done: readonly AppStepResultV1[] | undefined;
  /**
   * An act's `target-ambiguous` outcome, which ends its list, with the elements its name matched:
   * the answer lists them by their handles in the capture it carries.
   */
  ambiguous?: { readonly step: AppStepResultV1; readonly matched: readonly Element[] };
  /** The port told the run acts on the page (`acting`), told again when it ends. */
  acting?: PagePort;
}

/** What the executor holds for one conversation it serves. */
interface Served {
  /** Every request this document ran or runs, by id, until it leaves the conversation's state. */
  readonly runs: Map<string, Run>;
  readonly release: () => void;
  /** Set while the turn does not run and no request is open: releases after `APP_HOLD_LINGER_MS`. */
  linger: ReturnType<typeof setTimeout> | undefined;
}

/** The latest observation: its token, and its targets' elements and accessible names by handle. */
interface Observed {
  readonly token: string;
  readonly handles: ReadonlyMap<number, Element>;
  readonly names: ReadonlyMap<number, string>;
}

/** A wire step with its target's element, as the page driver takes it (`navigate` is the executor's). */
function pageStepOf(
  asked: Exclude<AppStepV1, { kind: "navigate" }>,
  target: Element | undefined,
): PageStep {
  switch (asked.kind) {
    case "back":
    case "forward":
      return { kind: asked.kind };
    case "press":
      return { kind: "press", key: asked.key, ...(target === undefined ? {} : { target }) };
    case "fill":
      return { kind: "fill", target: target!, text: asked.text };
    case "select":
      return { kind: "select", target: target!, option: asked.option };
    case "check":
      return { kind: "check", target: target!, checked: asked.checked };
    default:
      return { kind: asked.kind, target: target! };
  }
}

/** The document's own name for one observation: 128 random bits, also on a page served over http. */
function mintToken(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A step's refusal with what the driver said: the covering element, or its detail. */
function refusalOf(
  head: { readonly kind: AppStepV1["kind"]; readonly target?: string },
  refused: Extract<PageStepResult, { ok: false }>,
): AppStepResultV1 {
  return {
    ...head,
    outcome: refused.reason,
    ...(refused.reason === "target-covered" && refused.covering !== undefined
      ? { detail: coveringDetail(refused.covering) }
      : refused.detail === undefined
        ? {}
        : { detail: refused.detail.slice(0, APP_STEP_DETAIL_MAX_CHARS) }),
  };
}

/** A step's `detail` when the app is fenced: it takes no input until the fence lifts. */
const FENCED_DETAIL = "The app is fenced while a save installs or is held; it takes no input.";

export function createAppExecutor(options: AppExecutorOptions): AppExecutor {
  const served = new Map<string, Served>();
  /** The run whose Stop the frame shows. */
  let framed: Run | undefined;
  /** The frame left up after its run ended, for the conversation whose turn still runs. */
  let lingering:
    | { readonly conversationId: string; readonly timer: ReturnType<typeof setTimeout> }
    | undefined;
  const hideFrame = (): void => {
    clearTimeout(lingering?.timer);
    lingering = undefined;
    options.port()?.frame.hide();
  };
  /** Whether the document should report its page events, and what its page port was last told. */
  let reporting = false;
  let reported = false;
  /** Tells the page port; a port not installed yet is told at the next change. */
  const report = (): void => {
    if (reporting === reported) return;
    const port = options.port();
    if (port === undefined) return;
    reported = reporting;
    port.reportEvents(reporting);
  };
  /**
   * The latest observation's token with its targets' elements and accessible names by handle; the
   * next one replaces it.
   */
  let observed: Observed | undefined;

  /** The document's whole address: path, query and hash. */
  const address = (): string => {
    const { pathname, search, hash } = options.document().location;
    return `${pathname}${search}${hash}`;
  };

  const visibility = (): AppVisibilityV1 =>
    options.document().visibilityState === "hidden" ? "hidden" : "visible";

  /** Posts one of the run's commands; one that failed in transport (no decodable answer), twice. */
  const post = async (run: Run, command: HelmCommandV1): Promise<HelmCommandResult> => {
    const posted = await options.command(run.conversationId, command);
    return posted.ok || posted.failure.kind !== "transport"
      ? posted
      : options.command(run.conversationId, command);
  };

  /**
   * Ends the run. Its frame lingers (`APP_FRAME_LINGER_MS`), the cursor's tooltip hidden, unless
   * `now`.
   */
  const end = (run: Run, now = false): void => {
    if (run.ended) return;
    run.ended = true;
    run.wake?.();
    run.drive?.dispose();
    run.drive = undefined;
    if (framed !== run) return;
    framed = undefined;
    run.acting?.acting(false);
    run.acting = undefined;
    if (now) return hideFrame();
    options.port()?.frame.rest();
    clearTimeout(lingering?.timer);
    lingering = {
      conversationId: run.conversationId,
      timer: setTimeout(hideFrame, APP_FRAME_LINGER_MS),
    };
  };

  /**
   * The frame's Stop: the host ends the framed run's request `stopped-by-user` and the run stops
   * here at once; a lingering frame, with no request open, only hides.
   */
  const stop = (): void => {
    const run = framed;
    if (run === undefined) return hideFrame();
    void post(run, { type: "app_stop", requestId: run.request.requestId });
    end(run, true);
  };

  /**
   * The release the request names: installed, held, or not settled within the bound. A document
   * that holds a release answers `held` whatever the request names: it shows an older release than
   * the one served.
   */
  const released = (run: Run, port: PagePort): Promise<AppReleaseV1> => {
    const cursor = run.request.cursor;
    // No save in this turn: nothing to wait for.
    if (cursor === undefined) return Promise.resolve(port.held() ? "held" : "current");
    return new Promise((resolve) => {
      const finish = (release: AppReleaseV1): void => {
        clearTimeout(bound);
        cancel();
        run.wake = undefined;
        resolve(release);
      };
      const bound = setTimeout(() => finish("behind"), APP_RELEASE_WAIT_MS);
      const cancel = port.whenCursor(cursor, (state) =>
        finish(state === "installed" && !port.held() ? "current" : "held"),
      );
      run.wake = () => finish("behind");
    });
  };

  /**
   * Whether a document that held the release has since installed the one asked for: the request's
   * cursor, or with none named, a release other than the one it held at (`kept`). A release
   * stopped on a patch leaves the hold phase but installs nothing, so it is not one.
   */
  const installedSince = (run: Run, port: PagePort, kept: PagePortCursor | undefined): boolean => {
    const installed = port.installedCursor();
    if (port.held() || installed === undefined) return false;
    const asked = run.request.cursor;
    if (asked !== undefined) return installed.epoch === asked.epoch && installed.seq >= asked.seq;
    return installed.epoch !== kept?.epoch || installed.seq !== kept.seq;
  };

  /**
   * Waits until the document is settled, at most `APP_SETTLE_MAX_MS`: no server call in flight, no
   * route attempt open, the mount not fenced (unless `fencedIsSteady`) and `arrived()`. Answers
   * what was still pending when the bound ran out (a router navigation not arrived is `route`):
   * the run then captures what the document shows. Empty when it settled.
   */
  const settled = (
    run: Run,
    port: PagePort,
    arrived: () => boolean,
    fencedIsSteady: boolean,
  ): Promise<readonly AppSettlePendingV1[]> =>
    new Promise((resolve) => {
      let cancelIdle: (() => void) | undefined;
      let poll: ReturnType<typeof setTimeout> | undefined;
      const finish = (pending: readonly AppSettlePendingV1[] = []): void => {
        clearTimeout(bound);
        clearTimeout(poll);
        cancelIdle?.();
        run.wake = undefined;
        resolve(pending);
      };
      const look = (): void => {
        cancelIdle = port.whenIdle(() => {
          cancelIdle = undefined;
          if (arrived() && !port.routeAttemptOpen() && (fencedIsSteady || !port.fenced())) finish();
          else poll = setTimeout(look, APP_SETTLE_POLL_MS);
        });
      };
      const bound = setTimeout(
        () =>
          finish([
            // The port had not woken: a server call was in flight.
            ...(cancelIdle === undefined ? [] : (["calls"] as const)),
            ...(port.routeAttemptOpen() || !arrived() ? (["route"] as const) : []),
            ...(!fencedIsSteady && port.fenced() ? (["fenced"] as const) : []),
          ]),
        APP_SETTLE_MAX_MS,
      );
      run.wake = finish;
      look();
    });

  /** `promise`, or undefined once the run ended first. */
  const unlessEnded = <T>(run: Run, promise: Promise<T>): Promise<T | undefined> =>
    new Promise((resolve) => {
      run.wake = () => resolve(undefined);
      void promise.then((value) => {
        run.wake = undefined;
        resolve(value);
      });
    });

  /** Waits `ms`, or less when the run ends. */
  const pause = (run: Run, ms: number): Promise<void> =>
    new Promise((resolve) => {
      const finish = (): void => {
        clearTimeout(timer);
        run.wake = undefined;
        resolve();
      };
      const timer = setTimeout(finish, ms);
      run.wake = finish;
    });

  /** Waits until the host has the page events recorded so far, at most `APP_EVENTS_WAIT_MS`. */
  const reportedEvents = (run: Run, port: PagePort): Promise<void> =>
    new Promise((resolve) => {
      const finish = (): void => {
        clearTimeout(bound);
        run.wake = undefined;
        resolve();
      };
      const bound = setTimeout(finish, APP_EVENTS_WAIT_MS);
      run.wake = finish;
      void port.eventsReported().then(finish, finish);
    });

  const answer = (
    run: Run,
    result:
      | Omit<
          Extract<HelmAppResultCommandV1, { token: string }>,
          "type" | "requestId" | "visibility" | "steps"
        >
      | { readonly unavailable: AppUnavailableV1 },
    steps?: readonly AppStepResultV1[],
  ): void => {
    if (run.ended) return;
    void post(run, {
      type: "app_result",
      requestId: run.request.requestId,
      visibility: visibility(),
      ...(steps === undefined ? {} : { steps }),
      ...result,
    });
    // The person's own input took the tab back: the frame goes with the run.
    end(run, "interrupted" in result && result.interrupted === true);
  };

  /**
   * One step: its target resolved (a handle through the observation's handle map, a name by a walk
   * of the page as it is now) and checked, pointed at, then run and waited on. Undefined once the
   * run ended, `document` when a navigation replaces this document (its successor answers).
   */
  const step = async (
    run: Run,
    port: PagePort,
    drive: AppStepDriver,
    mount: Element,
    seen: Observed | undefined,
    asked: AppStepV1,
  ): Promise<AppStepResultV1 | "document" | undefined> => {
    const { kind } = asked;
    // `ownAppStepsV1` admits a handle, a name with its role, or neither (a press, a navigation).
    const { t, name: named } = asked as { readonly t?: number; readonly name?: string };
    let target: Element | undefined;
    let name: string | undefined;
    if (t !== undefined) {
      name = seen?.names.get(t);
      target = seen?.handles.get(t);
    } else if (named !== undefined) {
      // A fenced app is refused before its page is read: a name it does not show now is no defect.
      if (port.fenced()) return { kind, outcome: "target-disabled", detail: FENCED_DETAIL };
      const wanted = asked as NamedTarget;
      const found = findPageTargetsV1(mount, wanted);
      if (found.length === 0)
        return { kind, outcome: "target-not-found", detail: notFoundDetail(wanted) };
      // Never one of several: the answer lists them by handle, for the agent to choose.
      if (found.length > 1) {
        const refusal: AppStepResultV1 = {
          kind,
          target: named,
          outcome: "target-ambiguous",
          detail: ambiguousDetail(found.map((match) => match.element)),
        };
        run.ambiguous = { step: refusal, matched: found.map((match) => match.element) };
        return refusal;
      }
      target = found[0]!.element;
      name = found[0]!.name;
    }
    const head = { kind, ...(name === undefined || name === "" ? {} : { target: name }) };
    const settledAs = (result: PageSettleResult): AppStepResultV1 => ({
      ...head,
      outcome: "ok",
      ...(result.settled ? {} : { settled: false, pending: result.pending }),
      // Only a seen "no reaction" is reported; an absent answer writes nothing.
      ...(result.reacted === false ? { reactionSeen: false } : {}),
    });
    const label = appStepLabel(asked, name);
    if (asked.kind === "navigate") {
      // The route is a path on this site (`ownAppStepsV1`).
      drive.clearHover();
      port.frame.point(undefined, label);
      const before = address();
      const to = new URL(asked.route, options.document().location.href);
      let arrived: (() => boolean) | undefined;
      if (`${to.pathname}${to.search}${to.hash}` !== before) {
        if (port.navigate(to.href) === "document") return "document";
        arrived = () => address() !== before;
      }
      const quiet = await unlessEnded(run, drive.settle(arrived));
      return quiet === undefined ? undefined : settledAs(quiet);
    }
    if (t !== undefined && target === undefined)
      return {
        ...head,
        outcome: "step-invalid",
        detail: `The observation has no target ${String(t)}.`,
      };
    // An inert app takes no input: no step but a navigation dispatches into it.
    if (port.fenced()) return { ...head, outcome: "target-disabled", detail: FENCED_DETAIL };
    // An element the app reused for other content is not the target the observation named; one
    // whose name changed only in the state it shows (a select trigger's value) still is. A name
    // step's target was just found by its name.
    if (t !== undefined && target?.isConnected === true) {
      const now = pageTargetName(target);
      if (now !== (name ?? "") && !pageTargetNameKept(target, name ?? ""))
        return {
          ...head,
          outcome: "target-stale",
          detail: `Its name is now ${now === "" ? "empty" : JSON.stringify(now)}.`.slice(
            0,
            APP_STEP_DETAIL_MAX_CHARS,
          ),
        };
    }
    let pageStep = pageStepOf(asked, target);
    // A step that will not run moves nothing: no scroll, no cursor.
    const refused = drive.check(pageStep);
    if (refused !== null && !refused.ok) return refusalOf(head, refused);
    if (target === undefined) port.frame.point(undefined, label);
    else {
      port.frame.point(drive.reveal(target), label);
      await pause(run, APP_STEP_HIGHLIGHT_MS);
      if (run.ended) return undefined;
    }
    // Whether the app is at rest, asked last before the run: a call already in flight would read
    // as the step's reaction. Only a step whose reaction the driver judges asks.
    const reaction = PAGE_REACTING_STEPS.has(pageStep.kind)
      ? { atRest: await drive.atRest() }
      : undefined;
    if (run.ended) return undefined;
    // A history move lands in a later task: until the window's popstate, the route is pending.
    const view = options.document().defaultView;
    let popped = false;
    const pop = (): void => {
      popped = true;
    };
    const traversal = pageStep.kind === "back" || pageStep.kind === "forward";
    if (traversal) view?.addEventListener("popstate", pop);
    try {
      let ran = drive.run(pageStep, reaction);
      // A stale refusal dispatched nothing. A name step then takes the one target of its name and
      // role on the page now, at once: the app's rest was asked just before, and nothing ran since.
      for (let lookup = 1; lookup < APP_STEP_STALE_LOOKUPS && named !== undefined; lookup += 1) {
        if (ran.ok || ran.reason !== "target-stale") break;
        const found = findPageTargetsV1(mount, asked as NamedTarget);
        if (found.length !== 1) break;
        pageStep = pageStepOf(asked, found[0]!.element);
        const again = drive.check(pageStep);
        if (again !== null && !again.ok) return refusalOf(head, again);
        port.frame.point(drive.reveal(found[0]!.element), label);
        ran = drive.run(pageStep, reaction);
      }
      if (!ran.ok) return refusalOf(head, ran);
      const after = await unlessEnded(run, drive.settle(traversal ? () => popped : undefined));
      return after === undefined ? undefined : settledAs(after);
    } finally {
      if (traversal) view?.removeEventListener("popstate", pop);
    }
  };

  /**
   * An act's steps, in order; its handles against the observation its token names. Undefined once
   * the run ended or a step replaced this document.
   */
  const act = async (
    run: Run,
    port: PagePort,
    mount: Element,
  ): Promise<
    { readonly steps: readonly AppStepResultV1[]; readonly interrupted: boolean } | undefined
  > => {
    const { request } = run;
    const asked = request.steps ?? [];
    const seen = observed;
    /** The recording's refusal of step `index`, which a replay answers in place of running it. */
    const replayed = (index: number): AppStepResultV1 | undefined => {
      const recorded = request.recordedSteps?.[index];
      const step = asked[index];
      return recorded === undefined || recorded.outcome === "ok" || step === undefined
        ? undefined
        : { ...recorded, kind: step.kind, replayed: true };
    };
    // An observation the call named must be this document's latest, whatever its steps: its handles
    // name elements of that observation only. A list with no handle may name none.
    if (
      request.token === undefined
        ? asked.some((step) => "t" in step)
        : seen?.token !== request.token
    )
      return {
        steps:
          asked.length === 0
            ? []
            : [
                replayed(0) ?? {
                  kind: asked[0]!.kind,
                  outcome: "target-stale",
                  detail: APP_STALE_LIST_DETAIL,
                },
              ],
        interrupted: false,
      };
    const drive = (options.driver ?? pageStepDriver)(mount, port);
    run.drive = drive;
    const steps: AppStepResultV1[] = [];
    run.done = steps;
    // A save installing fences the app: its first step waits for the fence to lift, as long as a
    // settle waits. A fence that stays refuses the steps. A route still loading refuses a first
    // step that names its target by name: the name could be found on the page being left. A call
    // in flight changes what a page shows, not which page it is.
    const opening = await settled(run, port, () => true, false);
    if (run.ended) return undefined;
    const loading = opening.includes("route");
    for (const [index, asking] of asked.entries()) {
      // The person's own input wins: the run ends before its next step.
      if (drive.interrupted()) return { steps, interrupted: true };
      // Answered before the step acts: a step that replaces the document is then known.
      const begun = await post(run, {
        type: "app_step",
        requestId: request.requestId,
        index,
        steps: [...steps],
      });
      if (!begun.ok) end(run);
      if (run.ended) return undefined;
      const result =
        replayed(index) ??
        (index === 0 && loading && "name" in asking
          ? {
              kind: asking.kind,
              outcome: "target-disabled" as const,
              detail: APP_STEP_UNSETTLED_FIRST_NAME_DETAIL,
            }
          : await step(run, port, drive, mount, seen, asking));
      if (result === undefined || result === "document") return undefined;
      if (result.outcome !== "ok") {
        steps.push(result);
        break;
      }
      // A name is looked for on the page as it is: one that has not arrived (a route still loading)
      // could show the name on the page the app is leaving. The list ends, and its last step says so.
      const next = asked[index + 1];
      if (result.settled === false && next !== undefined && "name" in next) {
        steps.push({ ...result, detail: APP_STEP_UNSETTLED_NAME_DETAIL });
        break;
      }
      steps.push(result);
    }
    // Input during the last step ends the run as well.
    return { steps, interrupted: drive.interrupted() };
  };

  const perform = async (run: Run): Promise<void> => {
    const { request } = run;
    const port = options.port();
    framed = run;
    // The server calls the page makes from here until the run ends are the agent's.
    run.acting = port;
    port?.acting(true);
    // A lingering frame is taken over: it stays, with this run's Stop.
    clearTimeout(lingering?.timer);
    lingering = undefined;
    port?.frame.show(stop, request.intent);
    // First, and answered before anything moves: the host must know `from` when a navigation
    // replaces this document, and a request it no longer holds open for this document is not run.
    const started = await post(run, {
      type: "app_started",
      requestId: request.requestId,
      from: address().slice(0, APP_ROUTE_MAX_CHARS),
      visibility: visibility(),
    });
    if (!started.ok) end(run);
    if (run.ended) return;
    if (port === undefined) return answer(run, { unavailable: "no-page-port" });
    let arrived = (): boolean => true;
    if (request.route !== undefined) {
      const before = address();
      const target = new URL(request.route, options.document().location.href);
      if (`${target.pathname}${target.search}${target.hash}` !== before) {
        // A document navigation replaces this document: the host follows the tab and opens the
        // request again naming its successor. The frame stays until this document goes.
        if (port.navigate(request.route) === "document") return;
        // The router commits the address when its navigation lands.
        arrived = () => address() !== before;
      }
    }
    const held = await released(run, port);
    if (run.ended) return;
    const kept = port.installedCursor();
    let acted: { readonly steps: readonly AppStepResultV1[]; readonly interrupted: boolean } = {
      steps: [],
      interrupted: false,
    };
    if (request.kind === "act") {
      const mount = options.document().querySelector("[data-project-application]");
      if (mount?.getAttribute(PROJECT_VERSION_ATTRIBUTE) == null)
        return answer(run, { unavailable: "no-app" });
      const ran = await act(run, port, mount);
      if (ran === undefined) return;
      acted = ran;
    }
    const steps = request.kind === "act" ? acted.steps : undefined;
    // Rows the conversation wrote reach a live query by its refresh, which can arrive after the
    // page settles: read them now, and the settle waits for the reads.
    if (request.rowsWritten === true) port.refreshQueries();
    // A document that held the release stays fenced: that is what it shows.
    const pending = await settled(run, port, arrived, held === "held");
    if (run.ended) return;
    // A release installed meanwhile ends the hold: the document runs it now.
    const release = held === "held" && installedSince(run, port, kept) ? "current" : held;
    const captured = capturePageContext(options.document(), true, [], true, true);
    if (captured.kind !== "page")
      return answer(
        run,
        {
          unavailable:
            captured.kind === "unavailable" && captured.reason !== NO_RUNNING_APPLICATION_REASON
              ? "page-error"
              : "no-app",
        },
        steps,
      );
    // The result's log is what the host holds when the answer arrives. An event recorded in the
    // task that settled the page (the route change of this request's own navigation, an error
    // thrown as the route mounted) is posted a task later: the answer follows it.
    await reportedEvents(run, port);
    if (run.ended) return;
    // The handle map stays in the document, under the token the result carries: the host names
    // that token in the next `app_act`, and holds no element.
    const token = mintToken();
    const handles = captured.handles ?? new Map<number, Element>();
    observed = {
      token,
      handles,
      names: new Map(
        captured.snapshot.targets.flatMap((row) =>
          row.name === undefined ? [] : [[row.t, row.name] as const],
        ),
      ),
    };
    // An ambiguous name's matches, by their handles in this capture: the handles of this answer.
    const { ambiguous } = run;
    const answered =
      ambiguous === undefined
        ? steps
        : steps?.map((done) =>
            done === ambiguous.step
              ? {
                  ...done,
                  detail: ambiguousDetail(ambiguous.matched, {
                    handles,
                    snapshot: captured.snapshot,
                  }),
                }
              : done,
          );
    // The hover of the last step lasts into the capture; the answer's end clears it.
    answer(
      run,
      {
        token,
        release,
        pageContext: captured.snapshot,
        ...(acted.interrupted ? { interrupted: true as const } : {}),
        ...(pending.length === 0 ? {} : { settled: false as const, pending }),
      },
      answered,
    );
  };

  const start = (run: Run): void => {
    void perform(run).catch(() =>
      answer(
        run,
        { unavailable: "page-error" },
        run.done === undefined ? undefined : [...run.done],
      ),
    );
  };

  return Object.freeze({
    subscriptions(count: number): void {
      if (count > 0) return;
      reporting = false;
      report();
    },
    target: (token: string, t: number): Element | undefined =>
      observed?.token === token ? observed.handles.get(t) : undefined,
    observe(conversationId: string, state: HelmState | null): void {
      // Before its first snapshot nothing is known of the conversation.
      if (state === null) return;
      // The host holds this document's subscription: it keeps what the document reports from here.
      reporting = true;
      report();
      let entry = served.get(conversationId);
      // Every streamed record of every subscribed conversation passes here: one with no open
      // request, in a conversation this document does not serve, costs these two reads.
      if (entry === undefined && state.appRequests.length === 0) return;
      const clientId = state.appRequests.length === 0 ? null : options.clientId();
      const open = state.appRequests.filter((request) => request.clientId === clientId);
      if (entry !== undefined) {
        for (const [requestId, run] of entry.runs) {
          if (open.some((request) => request.requestId === requestId)) continue;
          end(run);
          entry.runs.delete(requestId);
        }
      }
      for (const request of open) {
        if (entry?.runs.has(request.requestId) === true) continue;
        if (entry === undefined) {
          // The executor's own subscription: a chat mounted in the app unmounts when the agent
          // navigates, and the document must stay a page of the conversation meanwhile.
          entry = { runs: new Map(), release: options.hold(conversationId), linger: undefined };
          served.set(conversationId, entry);
        }
        const run: Run = {
          conversationId,
          request,
          ended: false,
          wake: undefined,
          drive: undefined,
          done: undefined,
        };
        entry.runs.set(request.requestId, run);
        start(run);
      }
      // The turn stopped: nothing will take the lingering frame over.
      if (lingering?.conversationId === conversationId && state.connection !== "running")
        hideFrame();
      if (entry === undefined) return;
      const held = entry;
      if (held.runs.size > 0 || state.connection === "running") {
        clearTimeout(held.linger);
        held.linger = undefined;
      } else {
        // The turn stopped: a continuation round may start it again before the release.
        held.linger ??= setTimeout(() => {
          served.delete(conversationId);
          held.release();
        }, APP_HOLD_LINGER_MS);
      }
    },
  });
}
