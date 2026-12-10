/**
 * A replay's reading of tool results and its recorded answers, shared by Helm and the service: the
 * same reading for a result a conversation file recorded and for one a replay just received
 * (`tools/replay/README.md`, Divergence). It imports nothing, so `tools/replay` loads it under
 * Node's type stripping.
 */

/**
 * A tool result in the three fields a replay compares, and `replayed`, which only notes: the
 * `app_act` steps (numbered from 1) the replay answered with their recorded refusal and did not run.
 */
export interface ReplayOutcome {
  readonly status: string;
  readonly codes: readonly string[];
  readonly rendered?: { readonly outcome: string; readonly reason?: string };
  readonly replayed?: readonly number[];
}

/**
 * A scenario call's `recorded`: the fields of `ReplayOutcome` the record states, and `retired`, the
 * recorded diagnostic codes today's Karst no longer defines (`withRetiredCodes`). A comparison
 * marks them when it reads the recording; a scenario file never holds `retired`.
 */
export type ReplayRecorded = Partial<Omit<ReplayOutcome, "replayed">> & {
  readonly retired?: readonly string[];
};

/** The fields a result diverges on, as `differences` and `answersDiffer` report them. */
export type ReplayDifference = "status" | "codes" | "answers";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
/** A stated value as text: a string as it is, anything else as its JSON. */
const textOf = (value: unknown): string =>
  typeof value === "string" ? value : (JSON.stringify(value) ?? "undefined");

/**
 * `{status, codes, rendered?}` of an MCP tool result (`isError`, `structuredContent`).
 *
 * - `codes`: each diagnostic code of `diagnostics`, once, sorted, so the same codes in another
 *   order never differ. An `app_act` result adds `step-<n>:<outcome>` for each of its `steps` whose
 *   outcome is not `ok` (`step-1:target-covered`, numbered from 1), and any result with `ended`
 *   (`app_act`, `app_observe`) adds `ended:<ending>` when its run did not end `completed`. A `step-`
 *   code is divergent (`differences`): a click that did nothing in the recording and ran in the
 *   replay differs, though both results are `ok`. An `ended:` code is a note code (`replayNote`).
 * - `status`: `error` when the tool threw (`isError`); else the result's `status` (a write:
 *   `saved`, `unchanged`, ...) or its `outcome` (a read: `read`, `served`, ...), or `ok` when it
 *   states neither. A write kept as a draft with diagnostics is `refused`: the gate did not admit
 *   it.
 * - `rendered`: the `outcome` and `reason` of a saved write's render evidence, when it has one.
 * - `replayed`: the numbers of the `steps` marked `replayed`, when any is.
 */
export function outcomeOf(
  result: { readonly isError?: unknown; readonly structuredContent?: unknown } | undefined,
): ReplayOutcome {
  const value = isRecord(result?.structuredContent) ? result.structuredContent : {};
  const diagnostics = Array.isArray(value.diagnostics) ? (value.diagnostics as unknown[]) : [];
  const steps = Array.isArray(value.steps) ? (value.steps as unknown[]) : [];
  const codes = [
    ...new Set([
      ...diagnostics.map((diagnostic) =>
        textOf(isRecord(diagnostic) ? diagnostic.code : undefined),
      ),
      ...steps.flatMap((step, index) =>
        isRecord(step) && typeof step.outcome === "string" && step.outcome !== "ok"
          ? [`step-${index + 1}:${step.outcome}`]
          : [],
      ),
      ...(typeof value.ended === "string" && value.ended !== "completed"
        ? [`ended:${value.ended}`]
        : []),
    ]),
  ].sort();
  const stated = value.status ?? value.outcome;
  const raw = stated === undefined ? "ok" : textOf(stated);
  const status =
    result?.isError === true ? "error" : raw === "drafted" && codes.length > 0 ? "refused" : raw;
  const rendered = isRecord(value.rendered)
    ? {
        outcome: textOf(value.rendered.outcome),
        ...(value.rendered.reason === undefined ? {} : { reason: textOf(value.rendered.reason) }),
      }
    : undefined;
  const replayed = steps.flatMap((step, index) =>
    isRecord(step) && step.replayed === true ? [index + 1] : [],
  );
  return {
    status,
    codes,
    ...(rendered === undefined ? {} : { rendered }),
    ...(replayed.length === 0 ? {} : { replayed }),
  };
}

/** A note code: how a page run ended (`ended:document-replaced`), set by the person's navigation. */
const ENDED = "ended:";
const isNoteCode = (code: string): boolean => code.startsWith(ENDED);
/** The divergent codes, as one string to compare: all but the note codes and the `retired` ones. */
const divergentCodes = (codes: readonly string[], retired: readonly string[] = []): string =>
  codes.filter((code) => !isNoteCode(code) && !retired.includes(code)).join(",");

/** A diagnostic code as Karst's registry names one. */
const DIAGNOSTIC_CODE = /^KST_[A-Z0-9_]+$/u;

/**
 * `recorded` with `retired`: its diagnostic codes that `registered` (today's registry) does not
 * hold. Example: a run recorded `source_read` as `read` with KST_READ_INSIDE_TEMPLATE_INSTANCE, a
 * notice Karst has since removed; today the read returns `read` with no code. Marked retired, the
 * code is no divergence, so the replay goes on, and `replayNote` notes it. Step and `ended:` codes
 * are not diagnostic codes. `recorded` itself when none is retired.
 */
export function withRetiredCodes(
  recorded: ReplayRecorded,
  registered: (code: string) => boolean,
): ReplayRecorded {
  const retired = (recorded.codes ?? []).filter(
    (code) => DIAGNOSTIC_CODE.test(code) && !registered(code),
  );
  return retired.length === 0 ? recorded : { ...recorded, retired };
}
/** How a page run ended, as a note reads it: its `ended:` code's ending, else `completed`. */
const endingOf = (codes: readonly string[]): string =>
  codes.find(isNoteCode)?.slice(ENDED.length) ?? "completed";

/** A render outcome as a note reads it: `shown`, `not-observed (not-shown)`, `none` without one. */
const renderedText = (rendered: ReplayOutcome["rendered"]): string =>
  rendered === undefined
    ? "none"
    : rendered.reason === undefined
      ? rendered.outcome
      : `${rendered.outcome} (${rendered.reason})`;

/**
 * The fields on which `replayed` diverges from `recorded`, comparing only the fields `recorded`
 * states (a hand-written scenario may state fewer): `status`, and `codes` less the note codes and
 * the recorded codes Karst no longer defines (`retired`).
 * Empty when the replay agrees with the record. A difference that only describes the person's tab
 * or navigation (`rendered`, an `ended:` code) is no divergence: a replay cannot put its tab where
 * the person's was, and it changes no later scripted call; `replayNote` notes it.
 */
export function differences(recorded: ReplayRecorded, replayed: ReplayOutcome): ReplayDifference[] {
  const fields: ReplayDifference[] = [];
  if (recorded.status !== undefined && recorded.status !== replayed.status) fields.push("status");
  if (
    recorded.codes !== undefined &&
    divergentCodes(recorded.codes, recorded.retired) !== divergentCodes(replayed.codes)
  )
    fields.push("codes");
  return fields;
}

/**
 * One part of a replay row's note sentence: a `divergence` (`differences`, which can stop a
 * replay) or a `note` (`replayNote`). Its `text` carries its own punctuation, so the parts read on
 * as one sentence: `Differs from the recording: status` then `; rendered differently: shown →
 * not-shown.`
 */
export interface ReplayNotePart {
  readonly kind: "divergence" | "note";
  readonly text: string;
}

/**
 * The note on a result whose fields that describe only the person's tab or navigation differ
 * from `recorded`, comparing only the fields `recorded` states: `Rendered differently: shown →
 * not-shown` and `ended differently: document-replaced → completed`; then, for each step the
 * replay answered with its recorded refusal (`replayed`), `step 2's failure replayed, not
 * reproduced`; then the recorded codes Karst no longer defines (`retired`),
 * `KST_READ_INSIDE_TEMPLATE_INSTANCE is no longer in Karst`; joined by `; `; undefined when there is none. Never a divergence or a stop; shown on
 * the call's row and in reports, beside a divergence too.
 */
export function replayNote(
  recorded: ReplayRecorded | undefined,
  replayed: ReplayOutcome,
): string | undefined {
  if (recorded === undefined) return undefined;
  const changes: string[] = [];
  const rendered = recorded.rendered;
  if (
    rendered !== undefined &&
    (rendered.outcome !== replayed.rendered?.outcome ||
      rendered.reason !== replayed.rendered?.reason)
  )
    changes.push(
      `rendered differently: ${renderedText(rendered)} → ${renderedText(replayed.rendered)}`,
    );
  if (recorded.codes !== undefined) {
    const [was, now] = [endingOf(recorded.codes), endingOf(replayed.codes)];
    if (was !== now) changes.push(`ended differently: ${was} → ${now}`);
  }
  for (const step of replayed.replayed ?? [])
    changes.push(`step ${String(step)}'s failure replayed, not reproduced`);
  const retired = recorded.retired ?? [];
  if (retired.length > 0)
    changes.push(`${retired.join(", ")} ${retired.length === 1 ? "is" : "are"} no longer in Karst`);
  const note = changes.join("; ");
  return note === "" ? undefined : note.charAt(0).toUpperCase() + note.slice(1);
}

/** `value` as JSON with each object's keys sorted, so key order never differs. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    isRecord(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  );

/**
 * Whether an answered `ask_questions` result (its `structuredContent`) holds other answers than
 * the call's recorded `answer.answers`, which the replay gave: the `answers` difference (D4).
 */
export function answersDiffer(answer: ReplayAnswerV1 | undefined, structured: unknown): boolean {
  if (answer === undefined || !("answers" in answer)) return false;
  if (!isRecord(structured) || structured.status !== "answered") return false;
  return canonical(structured.answers) !== canonical(answer.answers);
}

/**
 * Every field on which a scenario call's finished result (`replayed`, read from `structured`, its
 * `structuredContent`) differs from the recording: `differences` against `recorded`, when stated,
 * then `answers` (`answersDiffer`). Helm's checks, the replay driver and the release check read it.
 */
export function callDifferences(
  call: { readonly recorded?: ReplayRecorded; readonly answer?: ReplayAnswerV1 },
  replayed: ReplayOutcome,
  structured: unknown,
): ReplayDifference[] {
  return [
    ...(call.recorded === undefined ? [] : differences(call.recorded, replayed)),
    ...(answersDiffer(call.answer, structured) ? (["answers"] as const) : []),
  ];
}

/** The tool call id the replay provider issues (`scriptedCallIds`), with Pi's `|<item id>` tail. */
const ISSUED_CALL_ID = /^(call_t\d+_m\d+_c\d+)(?:\|.*)?$/u;

/**
 * The view's call a replay's tool call id names (Pi's `callId|itemId`, or the issued `callId`
 * alone), or undefined when it names none. The view lists every scenario call by its issued id,
 * which numbers it by the scenario's own turn, message and call positions, dropped and
 * unreplayable calls included, so a dropped call never shifts another's answer.
 */
export function replayCallFor(
  view: { readonly calls: readonly ReplayCallViewV1[] },
  toolCallId: string,
): ReplayCallViewV1 | undefined {
  const issued = ISSUED_CALL_ID.exec(toolCallId)?.[1];
  return issued === undefined ? undefined : view.calls.find((call) => call.callId === issued);
}

/**
 * The person's recorded answer to a call that waits for them, as the scenario holds it
 * (`ScenarioAnswer` of the replay core, `tools/replay/README.md`): `ask_questions` `{answers}` or
 * `{skipped}`; `await_program` `{value, encoded?}` (`encoded`: the recorded result's codec bytes,
 * when its value holds a Date) or `{cancelled}`; a streamed save's `{preview}`, what it sent with
 * `answer_preview`, less `questionId`, by misfit and rename question id; a row request's
 * `{confirm}` or `{decline}`.
 */
export type ReplayAnswerV1 =
  | {
      readonly answers: readonly {
        readonly question: string;
        readonly selected: readonly string[];
        readonly custom: string;
      }[];
    }
  | { readonly skipped: true }
  | { readonly value: unknown; readonly encoded?: string }
  | { readonly cancelled: true }
  | {
      readonly preview: {
        readonly consent?: boolean;
        readonly choices?: Readonly<Record<string, unknown>>;
        readonly renames?: Readonly<Record<string, unknown>>;
      };
    }
  | { readonly confirm: true }
  | { readonly decline: true };

// ---------------------------------------------------------------------------------------------
// The replay provider and its control route
// ---------------------------------------------------------------------------------------------

/**
 * The Pi provider that answers from the replay the service serves (the replay file,
 * `.karst/state/replay.json`, as its replay slot holds it), with one model,
 * {@link KARST_REPLAY_MODEL_ID}: offered natively when the start found the file, in karstbox while
 * the slot serves a replay.
 */
export const KARST_REPLAY_PROVIDER_ID = "karst-replay";
export const KARST_REPLAY_MODEL_ID = "replay";

/**
 * The replay provider's answer to every request once the run stopped (`STOPPED_TEXT` in
 * `replay-responses.ts`, which imports nothing; `replay-route.test.ts` checks they match). Helm
 * hides the message that ended its replay chat while its stop notice shows.
 */
export const REPLAY_STOPPED_TEXT = "Replay: the run stopped before this request.";
/** The error code of a held save's answer that fails at a stop (`REPLAY_STOPPED_CODE` there too). */
export const REPLAY_STOPPED_ERROR_CODE = "replay_stopped";

/** The service's replay control route (`docs/specs/helm.md`): `GET` the view, `POST` a command. */
export const PROJECT_REPLAY_PATH = "/__karst/project/replay";

/** A scenario call as the control view lists it, in scenario order. */
export interface ReplayCallViewV1 {
  readonly id: string;
  /** The tool call id the provider issues for it (`call_t<T>_m<M>_c<C>`). */
  readonly callId: string;
  /** Its 1-based scenario turn, continuations counted. */
  readonly turn: number;
  readonly tool: string;
  readonly recorded?: ReplayRecorded;
  readonly answer?: ReplayAnswerV1;
}

/**
 * What holds the replay now: a request carrying results after `checkedThrough` (`results`, up to
 * call `through` of `turn`), a `holdBefore` call before its first event (`call`), or a streamed
 * save with a recorded `answer.preview` after its last argument delta, until Helm answered its
 * preview questions or its deadline passes (`answers`, D25), or the request past the end of a turn
 * the person stopped (`stop`, `turn` its 1-based scenario turn), until Helm cancels the turn, or
 * a request whose place follows the person's recorded app writes, until they ran (`app`, `after`
 * the place of the first that has not).
 */
export type ReplayHoldV1 =
  | { readonly kind: "results"; readonly turn: number; readonly through: string }
  | { readonly kind: "call"; readonly id: string }
  | { readonly kind: "answers"; readonly id: string }
  | { readonly kind: "stop"; readonly turn: number }
  | { readonly kind: "app"; readonly after: string };

/**
 * A scenario turn as the view lists it: the person's `prompt` or Karst's automatic `continuation`,
 * which the service sends after the turn before it; `stopped` when the person stopped it.
 */
export interface ReplayTurnViewV1 {
  readonly kind: "prompt" | "continuation";
  readonly stopped?: true;
}

/** `GET` of {@link PROJECT_REPLAY_PATH}, and the answer to each control `POST`. */
export interface ReplayViewV1 {
  readonly revision: 4;
  /**
   * The id the service minted when it opened this replay (at the start or a load): two opens of
   * the same file get different ids. Every control command names the one it was derived from.
   */
  readonly loadId: string;
  /** Each prompt turn's prompt, in order: the composer sends these exact texts. */
  readonly prompts: readonly string[];
  /** Every scenario turn, continuations included, in order; a call's `turn` indexes it from 1. */
  readonly turns: readonly ReplayTurnViewV1[];
  readonly calls: readonly ReplayCallViewV1[];
  /** The recorded model (`source.model`), for the model pill; null when the scenario names none. */
  readonly model: string | null;
  /**
   * The replay's name: a curated replay's `replay.title`, else the recorded chat's (`source.name`);
   * null when the scenario has neither.
   */
  readonly name: string | null;
  readonly onDivergence: "stop" | "continue";
  readonly holdBefore: readonly string[];
  readonly state: {
    readonly speed: number;
    readonly paused: boolean;
    readonly stopped: boolean;
    /** The last call id whose result Helm compared; null before the first. */
    readonly checkedThrough: string | null;
    readonly held: readonly ReplayHoldV1[];
    /**
     * The conversation the replay plays in: the first whose Pi posted to the route (its session id,
     * which Pi sends as `x-client-request-id`); null before. Every other one gets the stop line.
     */
    readonly conversation: string | null;
  };
}

/**
 * A streamed save's preview question, as Helm posts it (D25): `asked` when it opens; `answered`
 * when its answer was taken, with the misfit and rename ids it answered and `consent` when it
 * answered admission, or with none when a newer question replaced it.
 */
export interface ReplayPreviewQuestionV1 {
  /** The scenario call id of the save. */
  readonly call: string;
  readonly question: string;
  readonly choices?: readonly string[];
  readonly renames?: readonly string[];
  readonly consent?: true;
}

/**
 * `POST` of {@link PROJECT_REPLAY_PATH}: `loadId` and any of the other fields. `loadId` is the view's
 * the command was derived from; one naming another replay (a load replaced it) answers 409
 * `project-replay-closed` and changes nothing. `release` names a `holdBefore` call;
 * `checkedThrough` the last call whose result Helm compared; `stop` answers every later request
 * with the stop line; `asked` and `answered` a streamed save's preview question (D25): its last
 * argument delta goes out once no question it posted is unanswered and the answers given cover its
 * `answer.preview`.
 */
export interface ReplayControlCommandV1 {
  readonly loadId: string;
  readonly speed?: number;
  readonly paused?: boolean;
  readonly stop?: true;
  readonly release?: string;
  readonly checkedThrough?: string;
  /** A turn played again from this call (its turn's first): the acknowledgement goes back before it. */
  readonly uncheck?: string;
  readonly asked?: Pick<ReplayPreviewQuestionV1, "call" | "question">;
  readonly answered?: ReplayPreviewQuestionV1;
}

// ---------------------------------------------------------------------------------------------
// The in-place load (`docs/specs/browser-runtime.md`)
// ---------------------------------------------------------------------------------------------

/** The most a `load` command's body may hold; every other command keeps the control route's 4 KiB. */
export const REPLAY_LOAD_MAX_BYTES = 1_048_576;

/**
 * `POST` of {@link PROJECT_REPLAY_PATH} that loads a replay in place: `file` is a replay file
 * (`{scenario, options}`), `confirmed` whether the person confirmed the replace. Accepted whether
 * or not a replay is served.
 */
export interface ReplayLoadCommandV1 {
  readonly load: { readonly file: unknown; readonly confirmed: boolean };
}

/** Why a load refused at its check, changing nothing (`KST_REPLAY_IN_PLACE_REFUSED`). */
export const REPLAY_LOAD_REFUSAL_REASONS = Object.freeze([
  "edited",
  "busy",
  "program",
  "draft",
  "confirmation-held",
  "configuration",
  "accounts",
  "env-restart",
  "database-kind",
] as const);
export type ReplayLoadRefusalReasonV1 = (typeof REPLAY_LOAD_REFUSAL_REASONS)[number];

/** The step after the check that failed (`KST_REPLAY_IN_PLACE_FAILED`). */
export const REPLAY_LOAD_FAILED_STEPS = Object.freeze([
  "conversations",
  "env",
  "database",
  "restore",
  "replay",
] as const);
export type ReplayLoadFailedStepV1 = (typeof REPLAY_LOAD_FAILED_STEPS)[number];

/** The load's JSON answer: 200 `loaded`, 409 `refused`, 500 `failed`. */
export type ReplayLoadReplyV1 =
  | { readonly revision: 1; readonly outcome: "loaded" }
  | {
      readonly revision: 1;
      readonly outcome: "refused";
      readonly code: "KST_REPLAY_IN_PLACE_REFUSED";
      readonly reason: ReplayLoadRefusalReasonV1;
      readonly message: string;
    }
  | {
      readonly revision: 1;
      readonly outcome: "failed";
      readonly code: "KST_REPLAY_IN_PLACE_FAILED";
      readonly step: ReplayLoadFailedStepV1;
      readonly message: string;
    };

const hasExactly = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

/** The load's answer, checked exactly (no other field, a known reason or step); throws otherwise. */
export function parseReplayLoadReplyV1(value: unknown): ReplayLoadReplyV1 {
  if (isRecord(value) && value.revision === 1) {
    if (value.outcome === "loaded" && hasExactly(value, ["revision", "outcome"]))
      return { revision: 1, outcome: "loaded" };
    if (
      value.outcome === "refused" &&
      hasExactly(value, ["revision", "outcome", "code", "reason", "message"]) &&
      value.code === "KST_REPLAY_IN_PLACE_REFUSED" &&
      (REPLAY_LOAD_REFUSAL_REASONS as readonly unknown[]).includes(value.reason) &&
      typeof value.message === "string"
    )
      return {
        revision: 1,
        outcome: "refused",
        code: value.code,
        reason: value.reason as ReplayLoadRefusalReasonV1,
        message: value.message,
      };
    if (
      value.outcome === "failed" &&
      hasExactly(value, ["revision", "outcome", "code", "step", "message"]) &&
      value.code === "KST_REPLAY_IN_PLACE_FAILED" &&
      (REPLAY_LOAD_FAILED_STEPS as readonly unknown[]).includes(value.step) &&
      typeof value.message === "string"
    )
      return {
        revision: 1,
        outcome: "failed",
        code: value.code,
        step: value.step as ReplayLoadFailedStepV1,
        message: value.message,
      };
  }
  throw new TypeError("the replay load reply is invalid");
}
