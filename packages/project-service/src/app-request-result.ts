/**
 * The refused result of an `app_observe` or `app_act` call, as the model receives it: one KST_APP_OBSERVATION_UNAVAILABLE
 * diagnostic with its closed reason. Both sides of the boundary build it: authoring for a call it
 * does not send (`arguments`), serving for a request it cannot open or that ended
 * without an observation. Every sentence of a message is the host's: a document answers tokens.
 */
import {
  APP_TOOL_NAMES_V1,
  type AppLogServerFailureV1,
  type AppRequestDiagnosticV1,
  type AppRequestKindV1,
  type AppRequestRefusalV1,
  type AppRequestResultV1,
  type AppUnavailableV1,
} from "@karst/authoring-surface/app-tools-contract";
import { serveRegisteredDiagnosticV1 } from "@karst/authoring-surface/final-authoring-surface";

import { appLogWithServerFailuresV1 } from "@karst/classifier/page-context-host";
import { boundedReportText } from "./render-evidence.js";

/** What each reason but `app-detached` tells the agent; a caller's `detail` follows it. */
const REFUSAL_TEXT: Readonly<Record<Exclude<AppRequestRefusalV1, "app-detached">, string>> =
  Object.freeze({
    arguments: "The call's arguments are invalid.",
    "app-use-off":
      'The user turned off "Agent can use the app" for this chat. Do not use the app; say what you could not check.',
    "tab-busy": "The tab is running another chat's app request. Call again when it has ended.",
    "app-timeout": "The tab did not answer within the time limit.",
    "stopped-by-user":
      "The user pressed Stop on the tab. Do not use the app again unless the user asks.",
    "interrupted-by-user":
      "The user's own input in the app ended an earlier request of this message, so this call did not run. Read that request's observation before acting again.",
  });

const NO_CHAT =
  "The app is used through the browser tab that sent a chat's message. Do not use the app; say what you could not check.";
const OPEN_PAGE =
  "Ask the user to open the project page with this chat and send the request from there.";
const NO_TAB = `No browser tab can run this: the app is used through the tab that sent the message. ${OPEN_PAGE}`;
const GONE =
  "The tab's document went away during the request and no document of the tab opened this chat in time.";

/**
 * What each `app-detached` case tells the agent, whole: no sentence is true of all of them. No
 * chat; no tab to run the request; a tab whose document left; a tab that answered without an
 * observation (the document's {@link AppUnavailableV1}, or the service did not take what it sent).
 */
const DETACHED_TEXT = Object.freeze({
  "no-chat-host": `This service runs no chat. ${NO_CHAT}`,
  "no-chat": `This call comes from no chat. ${NO_CHAT}`,
  "no-sender": `${NO_TAB} The turn's message came from no browser tab.`,
  "no-app-page": `${NO_TAB} The message was sent from a page that shows no app.`,
  "no-page": `${NO_TAB} The tab that sent the message has no open page showing this chat.`,
  "document-gone": `${GONE} ${OPEN_PAGE}`,
  "document-gone-hidden": `${GONE} The tab was hidden, so its new document may not have loaded the chat in time. ${OPEN_PAGE}`,
  "no-app": "The tab answered, but its page shows no running app to observe.",
  "no-page-port": "The tab answered, but its page cannot run app requests.",
  "page-error": "The tab answered, but its page failed while it ran the request.",
  "snapshot-unread": "The tab answered, but the service did not take its snapshot.",
  "agent-stopped":
    "The tab answered, but the chat's agent had stopped, so its observation was not kept.",
} as const satisfies Record<AppUnavailableV1, string> & Record<string, string>);
/** Why a call is `app-detached`. */
export type AppDetachedV1 = keyof typeof DETACHED_TEXT;

type Carried = Pick<
  Extract<AppRequestResultV1, { readonly outcome: "refused" }>,
  "from" | "visibility" | "steps" | "stepRunning"
>;

function refused(
  kind: AppRequestKindV1,
  reason: AppRequestRefusalV1,
  message: string,
  carried: Carried,
): AppRequestResultV1 {
  return Object.freeze({
    outcome: "refused",
    diagnostics: Object.freeze([
      serveRegisteredDiagnosticV1({
        code: "KST_APP_OBSERVATION_UNAVAILABLE",
        fault: "user",
        message,
        repair: { id: "follow-app-refusal", params: { reason, tool: APP_TOOL_NAMES_V1[kind] } },
      }) as AppRequestDiagnosticV1,
    ] as const),
    ...(carried.from === undefined ? {} : { from: carried.from }),
    ...(carried.visibility === undefined ? {} : { visibility: carried.visibility }),
    ...(carried.steps === undefined ? {} : { steps: carried.steps }),
    ...(carried.stepRunning === undefined ? {} : { stepRunning: carried.stepRunning }),
  });
}

/**
 * The refused result for `reason`. `detail` adds what this refusal knows (the malformed field);
 * `carried` is what an opened request already knew.
 */
export function appRequestRefusedV1(
  kind: AppRequestKindV1,
  reason: Exclude<AppRequestRefusalV1, "app-detached">,
  detail?: string,
  carried: Carried = {},
): AppRequestResultV1 {
  const text = REFUSAL_TEXT[reason];
  return refused(kind, reason, detail === undefined ? text : `${text} ${detail}`, carried);
}

/**
 * The `app-detached` result for the case `why`. `detail` is the host's own sentence after the
 * case's text: what the service's receipt said of a snapshot it did not take.
 */
export function appDetachedV1(
  kind: AppRequestKindV1,
  why: AppDetachedV1,
  carried: Carried = {},
  detail?: string,
): AppRequestResultV1 {
  const text = DETACHED_TEXT[why];
  return refused(kind, "app-detached", detail === undefined ? text : `${text} ${detail}`, carried);
}

/** A server failure's text in a result's log, as a save result's `rendered` bounds one. */
const SERVER_FAILURE_TEXT_MAX = 240;

/**
 * `result` with the server failures recorded during the request in its log (`log.serverFailures`),
 * each its `entry` and its `text` cleaned and cut as a save result's `rendered` lists one:
 * recorded during the request, not necessarily caused by it. The rows are the failure ring's, at
 * most its 20, and the log with them stays within its bound (`appLogWithServerFailuresV1`).
 * Authoring adds them, and only for a chat that holds read_server_failures: these errors are the
 * author's.
 */
export function withAppServerFailuresV1(
  result: AppRequestResultV1,
  rows: readonly AppLogServerFailureV1[],
): AppRequestResultV1 {
  if (rows.length === 0) return result;
  return Object.freeze({
    ...result,
    log: appLogWithServerFailuresV1(
      result.log,
      rows.map(({ entry, text }) =>
        Object.freeze({ entry, text: boundedReportText(text, SERVER_FAILURE_TEXT_MAX) ?? "" }),
      ),
    ),
  });
}
