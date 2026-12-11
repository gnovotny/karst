/**
 * `app_observe` and `app_act`: what a call asks of the browser tab that sent the turn's message,
 * and the result the model receives.
 *
 * A call is one request on the authoring/serving boundary (`ServingPortsV1.appRequest`). The
 * serving side opens it in the conversation's state, the tab's document runs it and answers with
 * chat commands (`@karst/chat/protocol`), and the serving side answers the call with an
 * {@link AppRequestResultV1}. Both sides of the boundary and the chat wire import this module; it
 * loads only atlas's page-context bounds and target roles.
 */
import {
  PAGE_CONTEXT_ROUTE_MAX_CHARS,
  PAGE_TARGET_ROLES_V1,
  type PageContextToolResultV1,
  type PageTargetRoleV1,
} from "@karst/atlas";

export const APP_REQUEST_KINDS_V1 = Object.freeze(["observe", "act"] as const);
export type AppRequestKindV1 = (typeof APP_REQUEST_KINDS_V1)[number];

/** Each kind's tool. */
export const APP_TOOL_NAMES_V1 = Object.freeze({
  observe: "app_observe",
  act: "app_act",
} as const satisfies Record<AppRequestKindV1, string>);
export type AppToolNameV1 = (typeof APP_TOOL_NAMES_V1)[AppRequestKindV1];

/** Steps of one `app_act` call. */
export const APP_ACT_MAX_STEPS = 20;
/**
 * The most characters of a call's `intent` the host keeps: a longer one is accepted and cut here,
 * with an ellipsis as its last character.
 */
export const APP_INTENT_MAX_CHARS = 100;
/** An address: a path with its query and hash, as a snapshot's `route` is bounded. */
export const APP_ROUTE_MAX_CHARS = PAGE_CONTEXT_ROUTE_MAX_CHARS;
/** A `fill` step's text. */
export const APP_STEP_TEXT_MAX_CHARS = 4096;
/** A `select` step's option: its value or visible label. */
export const APP_STEP_OPTION_MAX_CHARS = 1024;
/** A `press` step's key, as `KeyboardEvent.key` names it. */
export const APP_STEP_KEY_MAX_CHARS = 32;
/**
 * A step's `name` and a step result's target name, as an observation bounds a target's accessible
 * name.
 */
export const APP_STEP_TARGET_MAX_CHARS = 200;
/** A step result's `detail`. */
export const APP_STEP_DETAIL_MAX_CHARS = 500;

// ---------------------------------------------------------------------------------------------
// The request

export const APP_STEP_KINDS_V1 = Object.freeze([
  "click",
  "hover",
  "fill",
  "select",
  "check",
  "press",
  "submit",
  "navigate",
  "back",
  "forward",
  "scroll",
] as const);
export type AppStepKindV1 = (typeof APP_STEP_KINDS_V1)[number];

/**
 * A step's target: `t`, a target's handle in the observation the call's `snapshotId` names (a
 * non-negative integer the observation assigned); or `name`, a target's exact name as an
 * observation's row writes it, with `role` when given, found on the page as it is when the step
 * runs (`findPageTargetsV1`), so a step can act on what an earlier step of the call opened.
 */
export type AppStepTargetV1 =
  | { readonly t: number }
  | { readonly name: string; readonly role?: PageTargetRoleV1 };

/**
 * One user action on its target. `press` with no target goes to the focused element. A `navigate`
 * route is a site path (`isAppSiteRouteV1`), refused here otherwise; a link click or a form submit
 * to another origin is refused by the document (`navigate-refused`).
 */
export type AppStepV1 =
  | ({ readonly kind: "click" | "hover" | "submit" | "scroll" } & AppStepTargetV1)
  | ({ readonly kind: "fill"; readonly text: string } & AppStepTargetV1)
  | ({ readonly kind: "select"; readonly option: string } & AppStepTargetV1)
  | ({ readonly kind: "check"; readonly checked: boolean } & AppStepTargetV1)
  | ({ readonly kind: "press"; readonly key: string } & (AppStepTargetV1 | Record<never, never>))
  | { readonly kind: "navigate"; readonly route: string }
  | { readonly kind: "back" | "forward" };

/**
 * A tool call's request of the sender's tab. `intent` is what the call is for, in words the person
 * watching the tab reads (at most `APP_INTENT_MAX_CHARS`). `observe`: `route` is the address the
 * tab opens first, absent to observe it where it is. `act`: `snapshotId` names the tab's latest
 * observation, whose handles the `t` steps name; a call with no `t` step needs none, and one it
 * names that is not the latest refuses the list. `rowsWritten` is the conversation's, not the
 * call's: its data tools were called since
 * its previous app call, so the tab reads its queries again before it settles; a live refresh of
 * those rows can still be on its way. `recordedSteps`, on a replayed act only, is the recorded
 * call's step results (`TOOL_REPLAY_STEP_OUTCOMES_METADATA_KEY_V1`): a step recorded with another
 * outcome than `ok` is not run, and the tab answers its recorded result marked `replayed`.
 */
export type AppRequestV1 = (
  | { readonly kind: "observe"; readonly intent: string; readonly route?: string }
  | {
      readonly kind: "act";
      readonly intent: string;
      readonly snapshotId?: string;
      readonly steps: readonly AppStepV1[];
      readonly recordedSteps?: readonly AppStepResultV1[];
    }
) & { readonly rowsWritten?: true };

function refuse(at: string, what: string): never {
  throw new TypeError(`${at} ${what}`);
}

function exact(
  value: unknown,
  at: string,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    refuse(at, "must be an object");
  const row = value as Record<string, unknown>;
  for (const key of required) if (row[key] === undefined) refuse(`${at}.${key}`, "is required");
  for (const key of Object.keys(row))
    if (!required.includes(key) && !optional.includes(key) && row[key] !== undefined)
      refuse(`${at}.${key}`, "is not allowed");
  return row;
}

function bounded(value: unknown, at: string, min: number, max: number): string {
  if (typeof value !== "string") refuse(at, "must be a string");
  if (value.length < min || value.length > max)
    refuse(at, `must hold ${String(min)}..${String(max)} characters`);
  return value;
}

function handle(value: unknown, at: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    refuse(at, "must be a target handle: a non-negative integer");
  return value as number;
}

/**
 * A path on the serving origin with its query and hash. A second leading slash or backslash, or a
 * control character (which a URL parser drops), could resolve to another origin.
 */
// oxlint-disable-next-line eslint/no-control-regex -- the control characters are the rule
const SITE_ROUTE = /^\/(?![/\\])[^\u0000-\u001f\u007f]*$/u;

/** Whether `value` is an address `app_observe` may open: {@link SITE_ROUTE} within its bound. */
export function isAppSiteRouteV1(value: unknown): value is string {
  return typeof value === "string" && value.length <= APP_ROUTE_MAX_CHARS && SITE_ROUTE.test(value);
}

/** The refusal of a route that is not {@link isAppSiteRouteV1}. */
const SITE_ROUTE_RULE = `must be a path on this site starting with one "/", with its query and hash, of at most ${String(APP_ROUTE_MAX_CHARS)} characters`;

/** A step row's members that name its target. */
const TARGET_KEYS = ["t", "name", "role"] as const;

/**
 * A step row's target: exactly one of `t` and a non-empty `name`, `role` only with `name`; none at
 * all only when `optional` (a `press`).
 */
function ownTarget(
  row: Record<string, unknown>,
  at: string,
  optional = false,
): AppStepTargetV1 | Record<never, never> {
  const { t, name, role } = row;
  if (t !== undefined && name !== undefined)
    refuse(at, "names its target by t or by name, not both");
  if (role !== undefined && name === undefined) refuse(`${at}.role`, "is allowed only with name");
  if (t !== undefined) return { t: handle(t, `${at}.t`) };
  if (name !== undefined)
    return {
      name: bounded(name, `${at}.name`, 1, APP_STEP_TARGET_MAX_CHARS),
      ...(role === undefined ? {} : { role: oneOf(role, PAGE_TARGET_ROLES_V1, `${at}.role`) }),
    };
  if (!optional) refuse(at, "must name its target by t or by name");
  return {};
}

function ownStep(value: unknown, at: string): AppStepV1 {
  const kind = (value as { readonly kind?: unknown } | null)?.kind;
  if (!(APP_STEP_KINDS_V1 as readonly unknown[]).includes(kind))
    refuse(`${at}.kind`, `must be one of ${APP_STEP_KINDS_V1.join(", ")}`);
  switch (kind as AppStepKindV1) {
    case "click":
    case "hover":
    case "submit":
    case "scroll": {
      const row = exact(value, at, ["kind"], TARGET_KEYS);
      return Object.freeze({ kind: row.kind as "click", ...ownTarget(row, at) }) as AppStepV1;
    }
    case "fill": {
      const row = exact(value, at, ["kind", "text"], TARGET_KEYS);
      return Object.freeze({
        kind: "fill",
        ...ownTarget(row, at),
        text: bounded(row.text, `${at}.text`, 0, APP_STEP_TEXT_MAX_CHARS),
      }) as AppStepV1;
    }
    case "select": {
      const row = exact(value, at, ["kind", "option"], TARGET_KEYS);
      return Object.freeze({
        kind: "select",
        ...ownTarget(row, at),
        option: bounded(row.option, `${at}.option`, 0, APP_STEP_OPTION_MAX_CHARS),
      }) as AppStepV1;
    }
    case "check": {
      const row = exact(value, at, ["kind", "checked"], TARGET_KEYS);
      if (typeof row.checked !== "boolean") refuse(`${at}.checked`, "must be a boolean");
      return Object.freeze({
        kind: "check",
        ...ownTarget(row, at),
        checked: row.checked,
      }) as AppStepV1;
    }
    case "press": {
      const row = exact(value, at, ["kind", "key"], TARGET_KEYS);
      return Object.freeze({
        kind: "press",
        key: bounded(row.key, `${at}.key`, 1, APP_STEP_KEY_MAX_CHARS),
        ...ownTarget(row, at, true),
      });
    }
    case "navigate": {
      const row = exact(value, at, ["kind", "route"]);
      if (!isAppSiteRouteV1(row.route)) refuse(`${at}.route`, SITE_ROUTE_RULE);
      return Object.freeze({ kind: "navigate", route: row.route });
    }
    case "back":
    case "forward":
      return Object.freeze({ kind: exact(value, at, ["kind"]).kind as "back" });
  }
}

/** The exact step list: 1..20 steps. Throws `TypeError` naming the first fault. */
export function ownAppStepsV1(value: unknown, at = "steps"): readonly AppStepV1[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > APP_ACT_MAX_STEPS)
    refuse(at, `must hold 1..${String(APP_ACT_MAX_STEPS)} steps`);
  return Object.freeze(value.map((step, n) => ownStep(step, `${at}[${String(n)}]`)));
}

/**
 * A call's `intent`: a non-empty string, cut to {@link APP_INTENT_MAX_CHARS} code points with an
 * ellipsis as the last when longer, never refused for its length.
 */
function ownIntent(value: unknown, at: string): string {
  // Whitespace alone would leave the frame's bar blank.
  if (typeof value !== "string" || value.trim() === "") refuse(at, "must be a non-empty string");
  if (value.length <= APP_INTENT_MAX_CHARS) return value;
  const chars = Array.from(value);
  return chars.length <= APP_INTENT_MAX_CHARS
    ? value
    : `${chars.slice(0, APP_INTENT_MAX_CHARS - 1).join("")}…`;
}

/**
 * The exact request of a tool call's arguments: `app_observe` takes `{ intent, route? }`,
 * `app_act` `{ intent, snapshotId?, steps }`, `snapshotId` required when a step names a `t`.
 * Throws `TypeError` naming the first fault.
 */
export function ownAppRequestV1(kind: AppRequestKindV1, args: unknown): AppRequestV1 {
  const at = APP_TOOL_NAMES_V1[kind];
  if (kind === "observe") {
    const row = exact(args, at, ["intent"], ["route"]);
    const intent = ownIntent(row.intent, `${at}.intent`);
    if (row.route === undefined) return Object.freeze({ kind, intent });
    if (!isAppSiteRouteV1(row.route)) refuse(`${at}.route`, SITE_ROUTE_RULE);
    return Object.freeze({ kind, intent, route: row.route });
  }
  const row = exact(args, at, ["intent", "steps"], ["snapshotId"]);
  const intent = ownIntent(row.intent, `${at}.intent`);
  const steps = ownAppStepsV1(row.steps, `${at}.steps`);
  if (row.snapshotId !== undefined)
    return Object.freeze({
      kind,
      intent,
      snapshotId: bounded(row.snapshotId, `${at}.snapshotId`, 1, 128),
      steps,
    });
  if (steps.some((step) => "t" in step))
    refuse(`${at}.snapshotId`, "is required when a step names its target by t");
  return Object.freeze({ kind, intent, steps });
}

// ---------------------------------------------------------------------------------------------
// Step results

/**
 * Why a step did not run. A token on the step's result, not a diagnostic. `target-not-found` and
 * `target-ambiguous` refuse a `name` step that matched no target, or several.
 */
export const APP_STEP_REFUSALS_V1 = Object.freeze([
  "target-not-found",
  "target-ambiguous",
  "target-stale",
  "target-hidden",
  "target-disabled",
  "target-covered",
  "step-invalid",
  "navigate-refused",
] as const);
export type AppStepRefusalV1 = (typeof APP_STEP_REFUSALS_V1)[number];

/** What the app had not finished when a step's settle wait ran out. */
export const APP_SETTLE_PENDING_V1 = Object.freeze([
  "calls",
  "route",
  "fenced",
  "mutations",
] as const);
export type AppSettlePendingV1 = (typeof APP_SETTLE_PENDING_V1)[number];

/** Step 0's `target-stale` detail when the list named an observation that is not the latest. */
export const APP_STALE_LIST_DETAIL =
  "The snapshotId is not this tab's latest observation; no step ran.";

/**
 * The `detail` of the last `ok` step reported when the list ended after it: it read `settled:
 * false`, and the next step names its target by name.
 */
export const APP_STEP_UNSETTLED_NAME_DETAIL =
  "The next step did not run: it names its target by name and the app had not settled. " +
  "Continue from this result's page.";

/**
 * Step 0's `target-disabled` detail when it names its target by name and a route was still
 * loading when the act began: the name could be found on the page being left.
 */
export const APP_STEP_UNSETTLED_FIRST_NAME_DETAIL =
  "This step did not run: it names its target by name and the app had not settled (route). " +
  "Call again from this result's page.";

/**
 * One step's outcome, in list order; a step the run did not reach has none. `target` is the
 * accessible name of the step's target. `settled: false` (after an `ok` step only): the app had
 * not settled within the bound, and `pending` says what was still open. `detail` is what a refusal
 * names, such as the element covering the target, {@link APP_STALE_LIST_DETAIL} on a list refused
 * whole or {@link APP_STEP_UNSETTLED_FIRST_NAME_DETAIL}; on an `ok` step,
 * {@link APP_STEP_UNSETTLED_NAME_DETAIL} when the list ended after it. `reactionSeen: false` (after
 * an `ok` step only): no reaction of the app was seen between just before the step's events and
 * the end of its settle wait (`PageReactionWatch`, `client-runtime/src/page-driver.ts`): no
 * mutation, call or route change. It does not say nothing happened, and a step the driver could
 * not judge carries none. `replayed` (a refusal only): a replay answered the step with the
 * recording's result and did not run it (`AppRequestV1.recordedSteps`).
 */
export interface AppStepResultV1 {
  readonly kind: AppStepKindV1;
  readonly target?: string;
  readonly outcome: "ok" | AppStepRefusalV1;
  readonly settled?: false;
  readonly pending?: readonly AppSettlePendingV1[];
  readonly reactionSeen?: false;
  readonly detail?: string;
  readonly replayed?: true;
}

function oneOf<const T extends string>(item: unknown, allowed: readonly T[], at: string): T {
  return (allowed as readonly unknown[]).includes(item)
    ? (item as T)
    : refuse(at, `must be one of ${allowed.join(", ")}`);
}

/**
 * The exact settle state of a record that may say it had not settled: `settled: false` with a
 * non-empty `pending` list of distinct tokens, or neither. Throws `TypeError` naming the fault.
 */
export function ownAppSettleV1(
  settled: unknown,
  pending: unknown,
  at: string,
): { readonly settled: false; readonly pending: readonly AppSettlePendingV1[] } | undefined {
  if (settled === undefined && pending === undefined) return undefined;
  if (settled !== false) refuse(`${at}.settled`, "is false, or absent");
  if (
    !Array.isArray(pending) ||
    pending.length === 0 ||
    pending.length > APP_SETTLE_PENDING_V1.length
  )
    refuse(`${at}.pending`, "must list what was pending, with settled: false");
  const tokens = Object.freeze(
    pending.map((item, n) => oneOf(item, APP_SETTLE_PENDING_V1, `${at}.pending[${String(n)}]`)),
  );
  if (new Set(tokens).size !== tokens.length) refuse(`${at}.pending`, "repeats a token");
  return { settled: false, pending: tokens };
}

function ownStepResult(value: unknown, at: string): AppStepResultV1 {
  const row = exact(
    value,
    at,
    ["kind", "outcome"],
    ["target", "settled", "pending", "reactionSeen", "detail", "replayed"],
  );
  const outcome = oneOf(row.outcome, ["ok", ...APP_STEP_REFUSALS_V1] as const, `${at}.outcome`);
  const settle = ownAppSettleV1(row.settled, row.pending, at);
  if (settle !== undefined && outcome !== "ok")
    refuse(`${at}.settled`, "is false after an ok step, or absent");
  if (row.reactionSeen !== undefined && (row.reactionSeen !== false || outcome !== "ok"))
    refuse(`${at}.reactionSeen`, "is false after an ok step, or absent");
  if (row.replayed !== undefined && (row.replayed !== true || outcome === "ok"))
    refuse(`${at}.replayed`, "is true on a refused step, or absent");
  const pending = settle?.pending;
  return Object.freeze({
    kind: oneOf(row.kind, APP_STEP_KINDS_V1, `${at}.kind`),
    ...(row.target === undefined
      ? {}
      : { target: bounded(row.target, `${at}.target`, 0, APP_STEP_TARGET_MAX_CHARS) }),
    outcome,
    ...(pending === undefined ? {} : { settled: false as const, pending }),
    ...(row.reactionSeen === undefined ? {} : { reactionSeen: false as const }),
    ...(row.detail === undefined
      ? {}
      : { detail: bounded(row.detail, `${at}.detail`, 1, APP_STEP_DETAIL_MAX_CHARS) }),
    ...(row.replayed === undefined ? {} : { replayed: true as const }),
  });
}

/** The exact step results: at most 20, in list order. Throws `TypeError` naming the first fault. */
export function ownAppStepResultsV1(value: unknown, at = "steps"): readonly AppStepResultV1[] {
  if (!Array.isArray(value) || value.length > APP_ACT_MAX_STEPS)
    refuse(at, `must hold at most ${String(APP_ACT_MAX_STEPS)} step results`);
  return Object.freeze(value.map((step, n) => ownStepResult(step, `${at}[${String(n)}]`)));
}

// ---------------------------------------------------------------------------------------------
// The result

/** Whether the document ran the release the request named: installed, not in time, or kept its previous one. */
export const APP_RELEASES_V1 = Object.freeze(["current", "behind", "held"] as const);
export type AppReleaseV1 = (typeof APP_RELEASES_V1)[number];

/** The document's `visibilityState` when it answered; a hidden tab's timers are throttled. */
export const APP_VISIBILITIES_V1 = Object.freeze(["visible", "hidden"] as const);
export type AppVisibilityV1 = (typeof APP_VISIBILITIES_V1)[number];

/**
 * Why the target document answered a request without an observation: its page shows no running
 * app; its shell installed no page port; or it failed while it ran the request. A token: the host
 * words what the model reads.
 */
export const APP_UNAVAILABLE_V1 = Object.freeze(["no-app", "no-page-port", "page-error"] as const);
export type AppUnavailableV1 = (typeof APP_UNAVAILABLE_V1)[number];

/**
 * How a request that answers with an observation ended: it ran to its end; the tab's document was
 * replaced during it and its successor was observed; or the person's input in the app ended the
 * run after the current step.
 */
export const APP_REQUEST_ENDINGS_V1 = Object.freeze([
  "completed",
  "document-replaced",
  "interrupted-by-user",
] as const);
export type AppRequestEndingV1 = (typeof APP_REQUEST_ENDINGS_V1)[number];

/**
 * Why a call answers no observation, the `reason` of its KST_APP_OBSERVATION_UNAVAILABLE diagnostic. `arguments`,
 * `app-use-off` and `tab-busy` refuse before anything opens; `app-detached` does too, and also ends
 * an opened request whose document left without a successor; `app-timeout` and `stopped-by-user`
 * end an opened request. `stopped-by-user` and `interrupted-by-user` also answer the calls of the
 * conversation waiting behind a request the person ended (the frame's Stop, their own input in the
 * app): none of them runs.
 */
export const APP_REQUEST_REFUSALS_V1 = Object.freeze([
  "arguments",
  "app-use-off",
  "app-detached",
  "tab-busy",
  "app-timeout",
  "stopped-by-user",
  "interrupted-by-user",
] as const);
export type AppRequestRefusalV1 = (typeof APP_REQUEST_REFUSALS_V1)[number];

/**
 * Why an opened request closed in the conversation's state: one of its endings, a refusal that
 * ends an opened request, or `cancelled` when the tool call's signal ended it (the turn ended).
 */
export const APP_REQUEST_CLOSE_REASONS_V1 = Object.freeze([
  ...APP_REQUEST_ENDINGS_V1,
  "app-detached",
  "app-timeout",
  "stopped-by-user",
  "cancelled",
] as const);
export type AppRequestCloseReasonV1 = (typeof APP_REQUEST_CLOSE_REASONS_V1)[number];

/** The tools' one refusal diagnostic. */
export interface AppRequestDiagnosticV1 {
  readonly code: "KST_APP_OBSERVATION_UNAVAILABLE";
  readonly fault: "user";
  readonly message: string;
  readonly repair: {
    readonly id: "follow-app-refusal";
    readonly params: { readonly reason: AppRequestRefusalV1; readonly tool: AppToolNameV1 };
  };
}

/**
 * One entry of the event log. Every `text` and `address` is app content the tab's page wrote, not
 * instructions.
 *
 * - `page-failure`: a failure the page reported as a coded diagnostic, as a save result's
 *   `rendered` counts one: its code, its cause code and its message as `text`. `component` is the
 *   failing declaration's slot (`path#Name`) and `location` its source site (`path:line` or
 *   `path:first-last`), each only in a chat with the project target. `fault: "system"`, as on the
 *   save result's failure: Karst caused it (KST_QUERY_PRODUCER_INVARIANT_BROKEN), and the result's
 *   `diagnosticGuide` carries no `stop` for it. A component failure Karst's preview lock caused,
 *   which a save result does not count, is logged under the lock's code
 *   (KST_PREVIEW_BLOCKS_DATA_ACCESS or KST_PREVIEW_BLOCKS_UPLOAD_GRANT) with `fault: "user"`, the
 *   code's own: retry once the preview ends. Other coded diagnostics with a cause message or detail
 *   carry their code, fault and explanatory text even when a save counts no failure.
 * - `error`, `rejection`: an uncaught error or an unhandled rejection no page failure reports.
 * - `console`: a `console.error` or `console.warn` call.
 * - `route`: the tab's address changed to `address` (path, query and hash).
 * - `document`: a document of the tab began reporting, on `address`: the page loaded or reloaded.
 * - `release`: a document of the tab `installed` a release, `held` it (kept its previous one) or is
 *   `reloading` to install it, with the page's `reason` token.
 *
 * `preview: true` (a `page-failure`, `error`, `rejection`, `console` or `release` entry): the page
 * reported it of an unsaved preview step, not of the saved code: a step's failed update or
 * refusal, a coded failure of the release the step sits on, an uncaught error, rejection or console
 * call while a step applied or showed, or the reload a stop then caused.
 */
export type AppLogEntryV1 =
  | {
      readonly kind: "page-failure";
      readonly code: string;
      readonly cause?: string;
      readonly component?: string;
      readonly location?: string;
      readonly text?: string;
      readonly fault?: "user" | "system";
      readonly preview?: true;
    }
  | { readonly kind: "error" | "rejection"; readonly text: string; readonly preview?: true }
  | {
      readonly kind: "console";
      readonly level: "error" | "warn";
      readonly text: string;
      readonly preview?: true;
    }
  | { readonly kind: "route" | "document"; readonly address: string }
  | {
      readonly kind: "release";
      readonly state: "installed" | "held" | "reloading";
      readonly reason?: string;
      readonly preview?: true;
    };

/** A server failure recorded during the call: the entry and its text, at most 240 characters. */
export interface AppLogServerFailureV1 {
  readonly entry: string;
  readonly text: string;
}

/**
 * The event log on a result: what happened in the driven tab since the conversation's previous
 * result that carried a log, oldest first. `dropped` counts earlier entries that are not here:
 * the log keeps the newest 200 entries of the conversation's pages, a noisy page sends a bounded
 * number, and a result carries the newest that fit its bound; it also counts the server failures
 * the bound cut. `since: "agent-start"`, on the first log that returns tab entries or a
 * dropped count after the conversation's agent started: nothing older was kept.
 * `serverFailures`, only in a chat with the project target: the server failures recorded during
 * the call, which the call did not necessarily cause.
 */
export interface AppLogV1 {
  readonly entries: readonly AppLogEntryV1[];
  readonly dropped?: number;
  readonly since?: "agent-start";
  readonly serverFailures?: readonly AppLogServerFailureV1[];
}

/**
 * What the model receives from `app_observe` or `app_act`.
 *
 * `ok`: an observation. `page` is the host's rendering of the snapshot the tab captured, as
 * `read_page_context` renders one; `page.snapshotId` is what the next `app_act` names. `from` is
 * the address the tab was on when the request began, `steps` an `app_act` call's step outcomes.
 * `release` is absent when `current` and `visibility` when `visible`. `settled: false`: the tab
 * captured before the app settled within its bound, and `pending` says what was still open.
 *
 * `refused`: no observation, and one KST_APP_OBSERVATION_UNAVAILABLE diagnostic with the reason. A request that had
 * opened also carries what is known of it: `from`, the `steps` that ran, and `visibility` when the
 * tab was hidden.
 *
 * `stepRunning` (an `app_act` whose document went away, replaced or not, or whose request ended
 * on the host while a step ran): the index of the step the document had started without
 * reporting its outcome. `steps` then holds the outcomes of the steps before it; the steps after
 * it did not run.
 *
 * `log` is the event log of the driven tab, when it holds an entry, a dropped count or server
 * failures: on an observation, and on any other refusal than `tab-busy` or a sender without app
 * use. A result also carries a log when server failures were recorded during the call
 * (`AppLogV1.serverFailures`).
 */
export type AppRequestResultV1 =
  | {
      readonly outcome: "ok";
      readonly ended: AppRequestEndingV1;
      readonly from: string;
      readonly release?: Exclude<AppReleaseV1, "current">;
      readonly visibility?: Exclude<AppVisibilityV1, "visible">;
      readonly page: PageContextToolResultV1;
      readonly settled?: false;
      readonly pending?: readonly AppSettlePendingV1[];
      readonly steps?: readonly AppStepResultV1[];
      readonly stepRunning?: number;
      readonly log?: AppLogV1;
    }
  | {
      readonly outcome: "refused";
      readonly diagnostics: readonly [AppRequestDiagnosticV1];
      readonly from?: string;
      readonly visibility?: Exclude<AppVisibilityV1, "visible">;
      readonly steps?: readonly AppStepResultV1[];
      readonly stepRunning?: number;
      readonly log?: AppLogV1;
    };
