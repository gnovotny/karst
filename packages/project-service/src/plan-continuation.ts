/**
 * Automatic continuation (`docs/specs/helm.md#automatic-continuation`). After a Helm or
 * application chat's turn settles, `HelmSession` asks this module two things: whether the settled
 * run leaves the person something to answer ({@link readContinuationTurn}), and, when it does not,
 * whether its request runs once more ({@link ContinuationChain}). A request runs on when an
 * argument guard stopped a call, when a save left `/` as the starter's placeholder page, while its
 * plan has open tasks of its own, when its answer stopped short of a step it named, or when its
 * answer said the request is not done. Pure:
 * no I/O, no timers; the chain lives in memory, so a restart drops it.
 */
import { callTargetResult, turnActivity, type ActivityTurn } from "@karst/chat/activity-model";
import { lastPlanOf } from "@karst/chat/plan";
import { HELM_CONTINUATION_LIMIT, type HelmContinuationKindV1 } from "@karst/chat/protocol";
import {
  KARST_REPLAY_MODEL_ID,
  KARST_REPLAY_PROVIDER_ID,
  REPLAY_STOPPED_TEXT,
} from "@karst/chat/replay";
import type { HelmMessage, HelmState, HelmToolCall } from "@karst/chat/state";
import type { PlanDetailsV1, PlanTaskV1 } from "@karst/authoring-surface/plan-tool";

import {
  homePlaceholderMessageV1,
  homePlaceholderParamsV1,
  type HomePlaceholderParamsV1,
} from "./home-placeholder-notice.js";

/** Continuations one person's message can lead to, all kinds together. */
const PER_REQUEST = HELM_CONTINUATION_LIMIT;
/** Next-step continuations one request may take: nothing measures their progress (spec value). */
const NEXT_STEP_BUDGET = 2;
/** Unfinished continuations one request may take; the second only after the first saved. */
const UNFINISHED_BUDGET = 2;
/**
 * Answers longer than this many characters are reports: a step named at their end is read as an
 * offer, not as work under way (spec value). A last line that only asks whether to go on is read
 * at any length.
 */
const NAMED_STEP_MAX_CHARS = 500;

// ================================================================================================
// The chain
// ================================================================================================

/** One decided continuation. */
export interface ContinuationVerdict {
  readonly kind: HelmContinuationKindV1;
  /** Its position, from 1, in the numbering its kind shows the person. */
  readonly count: number;
  /** The highest number that numbering can still reach in this request. */
  readonly limit: number;
  /** Its position among all of the request's continuations, 1 to {@link PER_REQUEST}. */
  readonly total: number;
}

type Tally = Readonly<Record<HelmContinuationKindV1, number>>;

/** Where one request's chain stands after its latest continuation. */
interface ChainState {
  readonly tally: Tally;
  /** The plan the chain follows; a continuation that sends no plan update keeps it. */
  readonly plan: PlanDetailsV1 | null;
  /** Task keys already open before the request: earlier work, never the request's own. */
  readonly inherited: ReadonlySet<string>;
  /** The request's open task keys when the latest continuation was decided. */
  readonly left: ReadonlySet<string>;
  /**
   * The latest continuation's kind: only after a `plan` or an `unfinished` one can a turn make no
   * progress.
   */
  readonly kind: HelmContinuationKindV1;
  /** The text that starts the latest continuation. */
  readonly note: string;
}

/** How each kind numbers its continuations for the person: `used` counts every kind. */
const NUMBERING: Readonly<
  Record<HelmContinuationKindV1, (tally: Tally, used: number) => { count: number; limit: number }>
> = {
  plan: (_tally, used) => ({ count: used + 1, limit: PER_REQUEST }),
  "next-step": (tally, used) => ({
    count: tally["next-step"] + 1,
    limit: Math.min(NEXT_STEP_BUDGET, tally["next-step"] + PER_REQUEST - used),
  }),
  "home-page": (_tally, used) => ({ count: used + 1, limit: PER_REQUEST }),
  unfinished: (tally, used) => ({
    count: tally.unfinished + 1,
    limit: Math.min(UNFINISHED_BUDGET, tally.unfinished + PER_REQUEST - used),
  }),
  "stopped-call": (_tally, used) => ({ count: used + 1, limit: PER_REQUEST }),
};

/**
 * A plan's unfinished tasks, keyed in plan order by text and status together (a change of either
 * is a different task), leaving out the keys in `skip`.
 */
function unfinished(
  plan: PlanDetailsV1 | null,
  skip: ReadonlySet<string> = new Set(),
): Map<string, PlanTaskV1> {
  const found = new Map<string, PlanTaskV1>();
  for (const entry of plan?.tasks ?? []) {
    const { text, status } = entry;
    const key = `${status}\n${text}`;
    if (status === "completed" || skip.has(key)) continue;
    found.set(key, entry);
  }
  return found;
}

function sameMembers(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const member of a) if (!b.has(member)) return false;
  return true;
}

/**
 * The continuations of one conversation. Each person's message starts a request; every
 * continuation it leads to belongs to that request, at most {@link PER_REQUEST} of them.
 *
 * - `stopped-call`: an argument guard stopped one of the turn's calls, which ended the turn
 *   ({@link ContinuationTurnReading.stopped}); at most one per request, before any other kind.
 * - `home-page`: the turn's saves left `/` as the starter's placeholder page
 *   ({@link ContinuationTurnReading.home}); at most one per request, before any other kind.
 * - `plan`: the request's plan still has a task open that was not already open, with the same text
 *   and status, before the request. It ends when a continuation saved no revision and leaves
 *   exactly the open tasks it found, in any order: no progress.
 * - `next-step`: no such task is open and the answer stopped before a step it named, or asked only
 *   whether to go on ({@link answerStance}); at most {@link NEXT_STEP_BUDGET} per request.
 * - `unfinished`: no such task is open and the answer said part of the request is not done
 *   ({@link answerStance}); at most {@link UNFINISHED_BUDGET} per request. An unfinished
 *   continuation that saved no revision made no progress and ends the chain.
 */
export class ContinuationChain {
  #state: ChainState | undefined;

  /**
   * Decides the turn that just settled. `chained` says that turn was itself a continuation, so it
   * extends the request's chain; any other turn starts a new chain (a person's command ends the
   * old one first, through {@link end}). `plan` is the plan the turn set, or null when it set none;
   * `earlierPlan` the conversation's plan before the turn, read only when a chain starts; `saved`
   * says the turn saved a revision; `home` is the turn's placeholder note, if any
   * ({@link ContinuationTurnReading.home}), and `homeDraft` the pending draft that holds `/`'s file
   * ({@link ContinuationTurnReading.homeDraft}), which the note then names instead; `stopped` is the
   * message of the guard that stopped a call of the turn ({@link ContinuationTurnReading.stopped}).
   * A null verdict also ends the chain.
   */
  decide(turn: {
    readonly chained: boolean;
    readonly saved: boolean;
    readonly plan: PlanDetailsV1 | null;
    readonly earlierPlan: PlanDetailsV1 | null;
    readonly answer: string | undefined;
    readonly home?: string | null | undefined;
    readonly homeDraft?: HomeDraft | undefined;
    readonly stopped?: string | undefined;
  }): ContinuationVerdict | null {
    const prior = turn.chained ? this.#state : undefined;
    this.#state = undefined;
    const tally: Tally = prior?.tally ?? {
      plan: 0,
      "next-step": 0,
      "home-page": 0,
      unfinished: 0,
      "stopped-call": 0,
    };
    const used = Object.values(tally).reduce((sum, taken) => sum + taken, 0);
    if (used >= PER_REQUEST) return null;

    const plan = turn.plan ?? prior?.plan ?? null;
    const inherited = prior?.inherited ?? new Set(unfinished(turn.earlierPlan).keys());
    const work = unfinished(plan, inherited);
    const left = new Set(work.keys());
    // A stopped call goes first: the turn ended inside it, so neither its answer nor its progress
    // says anything, and a second stop in the request ends the chain. Then a placeholder `/`. Then
    // open work of the request's own decides alone: after a plan continuation it continues on
    // progress or not at all. A saved revision is progress even when the plan reads as before; an
    // unfinished continuation that saved nothing made none.
    const stopped = turn.stopped;
    if (stopped !== undefined && tally["stopped-call"] > 0) return null;
    const home =
      stopped === undefined && typeof turn.home === "string" && tally["home-page"] === 0
        ? turn.home
        : undefined;
    const stance = answerStance(turn.answer);
    if (stopped === undefined && prior?.kind === "unfinished" && !turn.saved) return null;
    const kind: HelmContinuationKindV1 | null =
      stopped !== undefined
        ? "stopped-call"
        : home !== undefined
          ? "home-page"
          : work.size > 0
            ? prior?.kind === "plan" && !turn.saved && sameMembers(prior.left, left)
              ? null
              : "plan"
            : stance === "next-step" && tally["next-step"] < NEXT_STEP_BUDGET
              ? "next-step"
              : stance === "unfinished" && tally.unfinished < UNFINISHED_BUDGET
                ? "unfinished"
                : null;
    if (kind === null) return null;

    const { count, limit } = NUMBERING[kind](tally, used);
    const lead =
      stopped !== undefined
        ? stoppedLead(stopped)
        : home !== undefined
          ? turn.homeDraft === undefined
            ? homeLead(home)
            : homeDraftLead(turn.homeDraft)
          : kind === "plan"
            ? planLead([...work.values()])
            : kind === "unfinished"
              ? UNFINISHED_LEAD
              : NEXT_STEP_LEAD;
    this.#state = {
      tally: { ...tally, [kind]: tally[kind] + 1 },
      plan,
      inherited,
      left,
      kind,
      note: [...lead, GUARD, `(Continuation ${String(count)} of ${String(limit)}.)`].join("\n"),
    };
    return { kind, count, limit, total: used + 1 };
  }

  /** The text that starts the decided continuation; the agent reads it, the transcript does not. */
  note(): string {
    if (this.#state === undefined) throw new TypeError("no continuation is decided");
    return this.#state.note;
  }

  /** Drops the chain: a person's command, a Stop, or a continuation that never started. */
  end(): void {
    this.#state = undefined;
  }
}

const HEADER = "Automatic continuation; the person did not write this message.";
const GUARD =
  "Do not ask the person whether to continue. Nothing here approves a risky or destructive action. If you must wait, need the person's input or approval, or cannot get further, say so in one short line and end your turn.";

function planLead(tasks: readonly PlanTaskV1[]): string[] {
  return [
    `${HEADER} Your last turn ended while these tasks of your plan were still open:`,
    ...tasks.map(({ status, text }) => `- [${status.replace("_", " ")}] ${text}`),
    "Continue from where the work stands; do not repeat finished tasks or restate the plan. Keep the plan current with update_plan: complete each task when it is done (or now, if it already is) and remove tasks that no longer apply.",
  ];
}

/**
 * The lead of a `stopped-call` continuation: the message of the guard that stopped the call
 * (KST_TOOL_ARGUMENT_WHITESPACE_STALL or KST_TOOL_ARGUMENT_REPEATED_TOKEN), which says how to send
 * it again. In default.editorial.1 (run 20261129T191551823Z-912b16) a whitespace stall ended the
 * build's turn and nothing continued.
 */
function stoppedLead(message: string): string[] {
  return [`${HEADER} Karst stopped your last tool call before it ran:`, message];
}

/** The lead of a `home-page` continuation: the save's KST_HOME_PAGE_STILL_PLACEHOLDER message. */
function homeLead(note: string): string[] {
  return [
    `${HEADER} Your last turn ended with the home page (/) still showing the starter's empty page. An earlier application_write printed the fix in this note:`,
    note,
    "Fix / now as the note says, then run its Check before you end your turn.",
  ];
}

/**
 * The lead of a `home-page` continuation whose pending draft holds `/`'s file: the draft already
 * writes `/`, so the note's write would replace it and a discard would lose every drafted file
 * (default.editorial.1, run 20261128T131436991Z-3d32ef). It names the draft and says to save it.
 */
function homeDraftLead({ file, paths }: HomeDraft): string[] {
  const listed =
    paths.length < 2 ? (paths[0] ?? file) : `${paths.slice(0, -1).join(", ")} and ${paths.at(-1)!}`;
  return [
    `${HEADER} Your last turn ended with the working draft not saved, so / still shows the starter's empty page. The draft holds your edits to ${listed}.`,
    `Keep this draft: its ${file} is already your home page. discard_draft would delete every file above.`,
    "Fix what the diagnostics of your last drafted result name, with source_edit replacements: each edit checks the whole draft again, and the first that passes saves it. With nothing left to fix, call accept_draft.",
    'Check that the status is "saved". Call app_observe with {"intent":"Check the home page","route":"/"} and confirm it shows your home page.',
  ];
}

const NEXT_STEP_LEAD = [
  `${HEADER} Your last turn ended before its next step: it announced that step, or asked whether to continue, and did not take it.`,
  "Take that step now and carry the request through to completion; do not repeat finished work or earlier answers. If the request is already complete, say so in one short line and end your turn.",
];

const UNFINISHED_LEAD = [
  `${HEADER} Your last answer said part of the request is not done yet.`,
  "Do that part now, from where the work stands; do not repeat finished work or earlier answers. A missing field, relationship or page is work to add, not a blocker. If something does block it, name exactly what: the refused call and its diagnostic code, or the choice only the person can make. If the request is already complete, say so in one short line and end your turn.",
];

// ================================================================================================
// The settled run
// ================================================================================================

export interface ContinuationTurnInput extends Pick<
  HelmState,
  "messages" | "openQuestions" | "classifierWaiting" | "classifierTurn"
> {
  /** The message count at the run's first `agent_start`. */
  readonly since: number;
}

export interface ContinuationTurnReading {
  /**
   * The run cannot continue: a turn of the run, or the conversation's last turn, is a classifier
   * turn, asks a question or holds a confirmation open for the person; or no guard stopped a call
   * (`stopped`) and either its last assistant message did not stop `stop` or the answer's last line
   * asks the person or says it waits for them; or the replay provider's answer ends with its stop line.
   */
  readonly blocked: boolean;
  /**
   * The message of the argument guard that stopped a call of the run, which aborted it: the text of
   * the run's last `karst-source-generation-diagnostic` record (`pi-mcp-extension.ts`) when it is
   * KST_TOOL_ARGUMENT_WHITESPACE_STALL's or KST_TOOL_ARGUMENT_REPEATED_TOKEN's; undefined otherwise.
   */
  readonly stopped: string | undefined;
  /** The plan the run's own `update_plan` calls set last, or null. */
  readonly plan: PlanDetailsV1 | null;
  /** The plan in effect before the run, or null. */
  readonly earlierPlan: PlanDetailsV1 | null;
  /** A turn of the run saved a revision: some row of it carries an edit whose status is `saved`. */
  readonly saved: boolean;
  /** The text of the run's last assistant message. */
  readonly answer: string | undefined;
  /**
   * `/` after the run's project saves ({@link homeAfter}): the message of a KST_HOME_PAGE_STILL_PLACEHOLDER
   * note no later save can have changed, rendered again without the moves of pages whose URLs the
   * person's messages name, or with the move first when they contain no page path
   * ({@link homeNoteText}); null when a later save may have changed `/`; undefined when the run
   * saved no project revision.
   */
  readonly home: string | null | undefined;
  /**
   * The conversation's pending draft ({@link pendingDraft}) when it holds the `/` file of the note
   * `home` quotes; undefined otherwise.
   */
  readonly homeDraft: HomeDraft | undefined;
}

/** A pending draft that holds `/`'s page file `file`: the files it holds, in first-drafted order. */
export interface HomeDraft {
  readonly file: string;
  readonly paths: readonly string[];
}

const HOME_PLACEHOLDER = "KST_HOME_PAGE_STILL_PLACEHOLDER";

/** A KST_HOME_PAGE_STILL_PLACEHOLDER note: its message and its decoded `repair.params`. */
interface HomeNote {
  readonly message: string;
  readonly params: HomePlaceholderParamsV1 | undefined;
}

/**
 * Reads `/` from the run's saved project results, in order, without reading the project: a save
 * carrying KST_HOME_PAGE_STILL_PLACEHOLDER left `/` as the starter's placeholder page; a later save
 * that names the files it wrote (`paths`, an NF batch's `modules`), none of them `/`'s file (the
 * note's `repair.params.file`), left it so too; any other later save, or a note whose params do not
 * decode, may have changed it.
 */
function homeAfter(run: readonly HelmMessage[]): HomeNote | null | undefined {
  let home: HomeNote | null | undefined;
  const read = (part: HelmToolCall): void => {
    const result = callTargetResult(part);
    if (result?.status !== "saved" || result.target.kind !== "project") return;
    const note = result.diagnostics.find((diagnostic) => diagnostic.code === HOME_PLACEHOLDER);
    if (note !== undefined) {
      home = { message: note.message, params: homePlaceholderParamsV1(note.repair?.params) };
      return;
    }
    const wrote = [...(result.paths ?? []), ...(result.modules ?? []).map((module) => module.path)];
    const file = typeof home === "object" && home !== null ? home.params?.file : undefined;
    const keeps = file !== undefined && wrote.length > 0 && !wrote.includes(file);
    if (!keeps) home = null;
  };
  for (const message of run) {
    if (message.role !== "assistant") continue;
    for (const part of message.parts) {
      if (part.kind !== "tool") continue;
      for (const nested of part.nestedCalls ?? []) read(nested);
      read(part);
    }
  }
  return home;
}

/**
 * The files the conversation's working draft holds, from its project results alone: the `paths`
 * and `modules` (a fill that joined the draft) of each `drafted` one since the latest that left the draft clean (`draft.dirty` false: a save
 * or a discard). The draft lives across turns, so every message counts.
 */
function pendingDraft(messages: readonly HelmMessage[]): readonly string[] {
  let paths = new Set<string>();
  const read = (part: HelmToolCall): void => {
    const result = callTargetResult(part);
    if (result === null || result.target.kind !== "project") return;
    if (!result.draft.dirty) paths = new Set();
    else if (result.status === "drafted")
      for (const path of [
        ...(result.paths ?? []),
        ...(result.modules ?? []).map((row) => row.path),
      ])
        paths.add(path);
  };
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const part of message.parts) {
      if (part.kind !== "tool") continue;
      for (const nested of part.nestedCalls ?? []) read(nested);
      read(part);
    }
  }
  return [...paths];
}

/** Ways a turn holds something open for the person. */
const HOLDS_FOR_PERSON: readonly ((turn: ActivityTurn) => boolean)[] = [
  (turn) => turn.key.startsWith("classifier:"),
  (turn) => turn.icon === "question",
  (turn) => turn.rows.some((row) => row.open && row.view.state === "complete"),
];

function textOf(message: HelmMessage | undefined): string | undefined {
  if (message?.role !== "assistant" && message?.role !== "user") return undefined;
  const text = message.parts
    .map((part) => (part.kind === "text" ? part.text : undefined))
    .filter((piece) => piece !== undefined)
    .join("\n")
    .trim();
  return text === "" ? undefined : text;
}

/** The record the Pi bridge appends after an argument guard stopped a call (`pi-mcp-extension.ts`). */
const GENERATION_STOP_TYPE = "karst-source-generation-diagnostic";
/** The guards whose stop continues the request; each record's text starts with its code. */
const CONTINUED_GUARDS = [
  "KST_TOOL_ARGUMENT_WHITESPACE_STALL:",
  "KST_TOOL_ARGUMENT_REPEATED_TOKEN:",
];

/** {@link ContinuationTurnReading.stopped}: the run's last guard stop record's text, if any. */
function guardStop(run: readonly HelmMessage[]): string | undefined {
  for (let at = run.length - 1; at >= 0; at -= 1) {
    const message = run[at]!;
    if (message.role !== "custom" || message.customType !== GENERATION_STOP_TYPE) continue;
    const text = message.parts
      .map((part) => (part.kind === "text" ? part.text : ""))
      .join("")
      .trim();
    return CONTINUED_GUARDS.some((code) => text.startsWith(code)) ? text : undefined;
  }
  return undefined;
}

/**
 * Whether `text` names the URL `path` as a whole path: "a page at /volunteers lets me" names
 * `/volunteers`; "/volunteers/new" and "/team/volunteers" do not.
 */
function namesPath(text: string, path: string): boolean {
  const escaped = path.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}_./-])${escaped}(?!/?[\\p{L}\\p{N}_-])`, "iu").test(text);
}

/**
 * Whether `text` contains a page path: a `/` that no letter, digit, `_`, `.`, `:`, `/` or `-`
 * precedes, followed by a letter or digit ("a page at /volunteers"), or by a closing mark,
 * punctuation or the end ("the home page (/)", "a dashboard at /"). "and/or", "24/7", "200 g/l",
 * "https://x.org/a" and "recipes / ingredients" hold none.
 */
const PAGE_PATH = /(?<![\p{L}\p{N}_.:/-])\/(?:[\p{L}\p{N}]|[)\]"'’”*.,;:!?]|$)/mu;

/**
 * The note the continuation quotes: its message, or, when the person's messages name a page's URL,
 * the message rendered again without that page's move, since a moved page's URL stops serving;
 * when they contain no page path at all, rendered with the move first, since such a request's home
 * page is the list of the records it names first.
 */
function homeNoteText(
  note: HomeNote | null | undefined,
  messages: readonly HelmMessage[],
): string | null | undefined {
  if (note === null || note === undefined) return note;
  if (note.params === undefined) return note.message;
  const said = messages
    .filter((message) => message.role === "user")
    .map((message) => textOf(message) ?? "")
    .join("\n");
  const named = new Set(
    note.params.pages.map((page) => page.path).filter((path) => namesPath(said, path)),
  );
  if (named.size > 0) return homePlaceholderMessageV1(note.params, named);
  return PAGE_PATH.test(said)
    ? note.message
    : homePlaceholderMessageV1(note.params, new Set(), "move");
}

/** Reads the settled run (the messages from `since` on) for {@link ContinuationChain.decide}. */
export function readContinuationTurn(input: ContinuationTurnInput): ContinuationTurnReading {
  const before = input.messages.slice(0, input.since);
  const run = input.messages.slice(input.since);
  let reply: HelmMessage | undefined;
  for (let at = run.length - 1; at >= 0 && reply === undefined; at -= 1)
    if (run[at]!.role === "assistant") reply = run[at];
  const answer = textOf(reply);
  const runKeys = new Set(run.map((message) => message.key));
  const turns = turnActivity({
    messages: input.messages,
    openQuestions: input.openQuestions,
    classifierWaiting: input.classifierWaiting,
    classifierTurn: input.classifierTurn,
    running: false,
  });
  const watched = turns.filter((turn, at) => at === turns.length - 1 || runKeys.has(turn.key));
  const personHeld = watched.some((turn) => HOLDS_FOR_PERSON.some((holds) => holds(turn)));
  const stoppedClean = reply?.role === "assistant" && reply.stopReason === "stop";
  const note = homeAfter(run);
  const file = typeof note === "object" && note !== null ? note.params?.file : undefined;
  const draft = file === undefined ? [] : pendingDraft(input.messages);
  const stopped = guardStop(run);
  // A replay that stopped answers every request with its stop line (after what a stream already
  // sent, in the same message): going on would only add more.
  const replayStopped =
    reply?.role === "assistant" &&
    reply.provider === KARST_REPLAY_PROVIDER_ID &&
    reply.model === KARST_REPLAY_MODEL_ID &&
    answer?.trim().endsWith(REPLAY_STOPPED_TEXT) === true;
  return {
    blocked:
      personHeld ||
      replayStopped ||
      (stopped === undefined && (!stoppedClean || answerStance(answer) === "waits")),
    stopped,
    plan: lastPlanOf(run),
    earlierPlan: lastPlanOf(before),
    saved: watched.some((turn) => turn.saved),
    answer,
    home: homeNoteText(note, input.messages),
    homeDraft: file !== undefined && draft.includes(file) ? { file, paths: draft } : undefined,
  };
}

// ================================================================================================
// The answer's stance
// ================================================================================================

/**
 * What an answer leaves for after the turn:
 * - `waits`: its last line says the agent waits for the person, or asks the person something
 *   other than whether to go on with the work under way;
 * - `next-step`: its last line only asks whether to go on (at any length), or an answer of at most
 *   {@link NAMED_STEP_MAX_CHARS} characters closes on a step the agent takes now;
 * - `unfinished`: neither, and a sentence of it, at any length, says part of the request is not
 *   done ("the requested change isn't complete", "I couldn't add X", "I haven't yet added X");
 * - `done`: none of these.
 */
export type AnswerStance = "waits" | "next-step" | "unfinished" | "done";

export function answerStance(answer: string | undefined): AnswerStance {
  const trimmed = answer?.trim() ?? "";
  const lines = plainLines(trimmed);
  const lastLine = lines.at(-1);
  if (lastLine === undefined) return "done";
  const goOnOnly = asksOnlyToGoOn(lastLine);
  if (somewhere(PERSON_HOLD, wordsOf(lastLine)) || (lastLine.includes("?") && !goOnOnly)) {
    return "waits";
  }
  if (goOnOnly) return "next-step";
  const sentences = lines.flatMap((line) => cutLine(line, SENTENCE_MARKS, false));
  if (sentences.some((sentence, at) => saysUnfinished(sentence, sentences[at + 1])))
    return "unfinished";
  if (trimmed.length > NAMED_STEP_MAX_CHARS) return "done";
  const closing = closingClause(lines);
  return closing !== undefined && takesStepNow(closing) ? "next-step" : "done";
}

/** Characters rewritten before reading; a mapping to "" drops the character. */
const CHAR_FOLDS: Readonly<Record<string, string>> = {
  "‘": "'",
  "’": "'",
  ʼ: "'",
  "？": "?",
  "*": "",
  _: "",
  "`": "",
  "#": "",
  ">": "",
  "~": "",
};
/** A bullet or a number opening a list item. */
const ITEM_MARK = /^(?:[-+*]|\d+[.)])[ \t]+/u;

/** The answer's non-blank lines, lower case, without list marks or Markdown emphasis. */
function plainLines(answer: string): string[] {
  const out: string[] = [];
  for (const raw of answer.split("\n")) {
    let line = "";
    for (const char of raw.trimStart().replace(ITEM_MARK, "")) line += CHAR_FOLDS[char] ?? char;
    line = line.replaceAll("...", "…").trim().toLowerCase();
    if (line !== "") out.push(line);
  }
  return out;
}

const SENTENCE_MARKS = new Set([".", "!", "?", "…"]);
const CLAUSE_MARKS = new Set([...SENTENCE_MARKS, ";", ":"]);
const isSpace = (char: string | undefined): boolean => char !== undefined && /\s/u.test(char);

/**
 * Cuts one line after each mark in `marks` that whitespace follows, so "routes.tsx" or "3.23.8"
 * stays whole. With `dashes`, an en or em dash, or a hyphen with space on both sides, also cuts.
 */
function cutLine(line: string, marks: ReadonlySet<string>, dashes: boolean): string[] {
  const pieces: string[] = [];
  let piece = "";
  const close = (): void => {
    const done = piece.trim();
    if (done !== "") pieces.push(done);
    piece = "";
  };
  for (let at = 0; at < line.length; at += 1) {
    const char = line[at]!;
    const dash =
      char === "–" ||
      char === "—" ||
      (char === "-" && isSpace(line[at - 1]) && isSpace(line[at + 1]));
    if (dashes && dash) {
      close();
      continue;
    }
    piece += char;
    if (marks.has(char) && isSpace(line[at + 1])) close();
  }
  close();
  return pieces;
}

/**
 * Whether a line's last sentence only asks to go on with the work under way, and no earlier
 * sentence of the line asks anything. A colon or a dash does not end a sentence, so "Next is the
 * production deploy: continue?" asks about the deploy.
 */
function asksOnlyToGoOn(line: string): boolean {
  const sentences = cutLine(line, SENTENCE_MARKS, false);
  const last = sentences.pop();
  if (last === undefined || !last.endsWith("?")) return false;
  return (
    sentences.every((sentence) => !sentence.includes("?")) && whole(GO_ON_QUESTION, wordsOf(last))
  );
}

/** The answer's last clause, passing over closing remarks that nothing is needed from the person. */
function closingClause(lines: readonly string[]): string | undefined {
  const clauses = lines.flatMap((line) => cutLine(line, CLAUSE_MARKS, true));
  let at = clauses.length - 1;
  while (at > 0 && whole(NOTHING_NEEDED, wordsOf(clauses[at]!))) at -= 1;
  return clauses[at];
}

/**
 * Whether a sentence says the request, or a part of it the agent tried, is not done. It does not
 * count when it or the sentence after it (`next`) puts the work off until the person acts or until
 * later, or offers it ("I haven't added CSV export yet. I can add it if you want."), or when it
 * reports a way around it ("I couldn't use the slot, so I wrote the query by hand.").
 */
function saysUnfinished(sentence: string, next: string | undefined): boolean {
  const words = wordsOf(sentence);
  if (somewhere(DEFERRED, words) || somewhere(DEFERRED, wordsOf(next ?? ""))) return false;
  if (somewhere(WORKED_AROUND, words)) return false;
  return (
    somewhere(NOT_COMPLETE, words) ||
    somewhere(COULD_NOT, words) ||
    somewhere(GAVE_UP, words) ||
    (words.includes("yet") && somewhere(NOT_YET_DONE, words))
  );
}

/** Clauses that cannot name a step taken now, whatever their verb. */
const NOT_NOW: readonly ((clause: string, words: readonly string[]) => boolean)[] = [
  (clause) => clause.endsWith("?"),
  (_clause, words) => somewhere(DEFERRED, words),
];

/** Whether a clause announces a step the agent takes now, or reports one under way. */
function takesStepNow(clause: string): boolean {
  const words = wordsOf(clause);
  if (NOT_NOW.some((refuses) => refuses(clause, words))) return false;
  if (starts(ANNOUNCES, words) || starts(UNDER_WAY, words)) return true;
  // A clause that is only the work, left open: "Typechecking the project…"
  return /[:…]$/u.test(clause) && starts(BARE_UNDER_WAY, words);
}

// ================================================================================================
// A small word grammar
// ================================================================================================
//
// A rule reads a clause's words from a position and returns every position where a match of it can
// end; an empty list means no match. Rules combine by sequence, choice, option and repetition, and
// try every alternative, so "look" and "look into" need no ordering.

type Rule = (words: readonly string[], at: number) => readonly number[];

/** Lower-case words with inner apostrophes, dots and hyphens: "i'll", "utils.ts", "re-run". */
function wordsOf(text: string): string[] {
  return text.match(/[\p{L}\p{N}]+(?:['.-][\p{L}\p{N}]+)*/gu) ?? [];
}

/** Literal word sequences, alternatives separated by "|": `phrase("ok|is it ok")`. */
function phrase(spec: string): Rule {
  const options = spec.split("|").map((option) => option.trim().split(/\s+/u));
  return (words, at) =>
    options
      .filter((option) => option.every((word, offset) => words[at + offset] === word))
      .map((option) => at + option.length);
}

/** One word that passes `test`. */
const word =
  (test: (word: string) => boolean): Rule =>
  (words, at) =>
    at < words.length && test(words[at]!) ? [at + 1] : [];

const either =
  (...rules: Rule[]): Rule =>
  (words, at) =>
    rules.flatMap((rule) => rule(words, at));

const then =
  (...rules: Rule[]): Rule =>
  (words, at) =>
    rules.reduce<readonly number[]>(
      (ends, rule) => [...new Set(ends.flatMap((end) => rule(words, end)))],
      [at],
    );

const optional =
  (rule: Rule): Rule =>
  (words, at) => [at, ...rule(words, at)];

/** Zero to `most` matches of `rule` in a row. */
const several =
  (rule: Rule, most = Number.POSITIVE_INFINITY): Rule =>
  (words, at) => {
    const reached = new Set([at]);
    let frontier: readonly number[] = [at];
    for (let round = 0; round < most && frontier.length > 0; round += 1) {
      frontier = frontier.flatMap((end) => rule(words, end)).filter((end) => !reached.has(end));
      for (const end of frontier) reached.add(end);
    }
    return [...reached];
  };

const whole = (rule: Rule, words: readonly string[]): boolean =>
  rule(words, 0).includes(words.length);
const starts = (rule: Rule, words: readonly string[]): boolean => rule(words, 0).length > 0;
const somewhere = (rule: Rule, words: readonly string[]): boolean =>
  words.some((_word, at) => rule(words, at).length > 0);

/** Base forms an "-ing" word may come from: "typing" -> type, "running" -> run. */
function ingBases(token: string): string[] {
  if (token.length < 5 || !token.endsWith("ing")) return [];
  const stem = token.slice(0, -3);
  const bases = [stem, `${stem}e`];
  if (stem.at(-1) === stem.at(-2)) bases.push(stem.slice(0, -1));
  return bases;
}

/** A word that is one of `bases`, plain or in its "-ing" form. */
const verbForm = (...bases: string[]): Rule =>
  word((token) => bases.includes(token) || ingBases(token).some((base) => bases.includes(base)));

// ================================================================================================
// Phrases
// ================================================================================================

/** Words that may open a clause before what it says: "Okay, now", "So", "Next". */
const LEAD_IN = several(
  phrase(
    "and|so|then|now|next|first|also|well|ok|okay|alright|all right|right|good|great|perfect|done|cool",
  ),
);
const YOU = phrase("you|your");
/** The person's leave for something. */
const LEAVE = phrase(
  "approval|confirmation|go-ahead|sign-off|signoff|say-so|permission|blessing|ok|okay",
);
const THE_PERSONS = phrase("your|the person's|the user's");

// -- Asking only whether to go on --------------------------------------------------------------

/** Asking leave: "Shall I", "Want me to", "Is it okay if I", "Happy for me to". */
const MAY_I = either(
  then(phrase("shall|should|can|could|may|might"), phrase("i")),
  then(optional(phrase("do you|would you|you")), phrase("want|like"), phrase("me to")),
  then(
    optional(phrase("is it|is that")),
    phrase("ok|okay|alright|fine"),
    phrase("if i|for me to|to"),
  ),
  then(phrase("mind|ready|happy"), phrase("if i|for me to")),
);
/**
 * Going on with the same work. "Proceed" and "go ahead" ask sign-off for a proposal, which only the
 * person can give, so they are not here.
 */
const GO_ON = either(
  phrase("continue|resume"),
  then(phrase("keep"), phrase("going|working|at it|on")),
  then(phrase("carry|go|press|move|push"), phrase("on")),
);
/** Units of work named only generically; a plural adds "s". Any other noun names the work. */
const GENERIC_UNITS = new Set(
  "bit change file item one page part piece screen section step task".split(" "),
);
const UNIT = word(
  (token) =>
    GENERIC_UNITS.has(token) || (token.endsWith("s") && GENERIC_UNITS.has(token.slice(0, -1))),
);
const COUNT = either(
  word((token) => /^\d+$/u.test(token)),
  phrase("two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|few|couple|couple of|several"),
);
const STEP_NUMBER = word((token) => /^\d+(?:-\d+)?$/u.test(token));
const THE = optional(phrase("the"));
/** What is left of the work under way, as a position, never by name. */
const WHAT_REMAINS = either(
  then(
    THE,
    phrase("rest|remainder"),
    optional(
      then(phrase("of"), either(phrase("it|them"), then(phrase("the"), optional(COUNT), UNIT))),
    ),
  ),
  then(THE, phrase("remaining"), optional(COUNT), optional(UNIT)),
  then(THE, phrase("others|other ones")),
  then(THE, phrase("next"), optional(either(UNIT, phrase("phase|stage|batch|round")))),
  then(
    phrase("step|steps"),
    STEP_NUMBER,
    several(then(optional(phrase("and|to|through")), STEP_NUMBER)),
  ),
  phrase("what's left|what is left|what remains|where i left off|from here|from there"),
);
const GO_ON_QUESTION = then(
  LEAD_IN,
  optional(MAY_I),
  optional(phrase("just|go ahead and")),
  GO_ON,
  optional(then(optional(phrase("with|on|to|onto|into|through")), WHAT_REMAINS)),
  optional(phrase("now|then|too")),
);

// -- Waiting for the person --------------------------------------------------------------------

const I_WILL = phrase(
  "i'll|i will|i'm|i am|i'm going to|i am going to|let me|i'd better|i should|i need to",
);
/** The agent holds still, or the work waits on the person's answer or leave. */
const PERSON_HOLD = either(
  then(
    I_WILL,
    optional(phrase("now|just")),
    either(
      verbForm("wait", "pause"),
      then(verbForm("stop", "hold"), phrase("here|there|off|on|for now")),
    ),
  ),
  then(verbForm("wait", "await"), optional(phrase("for|on|until")), YOU),
  then(THE_PERSONS, LEAVE),
  phrase("over to you|up to you|your call|your choice|your decision"),
);
/** A step put off until the person acts, or until later. */
const DEFERRED = either(
  then(phrase("if|when|once|after|unless|until|as soon as|whenever"), YOU),
  then(THE_PERSONS, LEAVE),
  phrase(
    "once approved|if approved|later|tomorrow|another time|some other time|in a bit|in a while",
  ),
  then(phrase("next"), phrase("time|week|month|session")),
);
/** "Nothing needed from you." and its kin, passed over when finding the closing clause. */
const FROM_PERSON = phrase("from you|of you|for you to do|on your side|on your end|on your part");
const NOTHING_NEEDED = then(
  optional(phrase("there's|there is")),
  phrase("nothing|nothing else|nothing more|no action|no input"),
  optional(phrase("is")),
  either(then(phrase("needed|required"), optional(FROM_PERSON)), FROM_PERSON),
);

// -- The request not done ----------------------------------------------------------------------

/**
 * What the agent was asked to do, named generically ("the requested change", "the fix", "it"), or
 * by any one-word noun after "requested" other than records ("the requested listing", not "the
 * requested data").
 */
const THE_WORK = either(
  then(
    optional(phrase("the|this|that|your|my")),
    optional(phrase("requested")),
    phrase("change|changes|fix|feature|task|work|request|update|job"),
  ),
  then(
    optional(phrase("the|this|that|your|my")),
    phrase("requested"),
    word((token) => !RECORDS.has(token)),
  ),
  phrase("it|this|that"),
);
const DONE_WORD = phrase("complete|completed|finished|done");
/** "The requested change isn't complete", "the requested fix is incomplete". */
const NOT_COMPLETE = then(
  THE_WORK,
  either(
    then(
      phrase("isn't|is not|wasn't|was not|aren't|are not|still isn't|is still not"),
      optional(phrase("yet|fully|quite")),
      DONE_WORD,
    ),
    then(
      phrase("is|was|are|remains|stays|is still|still"),
      phrase("incomplete|unfinished|not complete|not finished|not done"),
    ),
  ),
);
/** Making or changing what was asked for, as "I couldn't" names it. */
const MAKE_VERB = phrase(
  "add|apply|build|change|complete|connect|create|finish|fix|get|implement|make|save|update|wire",
);
/**
 * "I couldn't add the count", "I wasn't able to finish the form". "I can't" is left out: it states
 * a limit ("I can't change existing rows from code"), not work left undone.
 */
const COULD_NOT = then(
  phrase(
    "i couldn't|i could not|i wasn't able to|i was not able to|i was unable to|i'm unable to|i am unable to|i didn't manage to|i did not manage to|i failed to",
  ),
  optional(phrase("yet|fully|quite")),
  MAKE_VERB,
);
/** Words after which an unmade thing is records, not work: "I haven't added any volunteers yet". */
const RECORDS = new Set("any data entries records rows sample".split(" "));
/** "I haven't changed the app", read only in a sentence that says "yet". */
const NOT_YET_DONE = then(
  phrase("i haven't|i have not|i've not"),
  optional(phrase("yet|fully")),
  phrase(
    "added|applied|built|changed|completed|connected|created|finished|fixed|implemented|made|updated|wired",
  ),
  word((token) => !RECORDS.has(token)),
);
/** Past forms that report done work, beside those ending in "-ed". */
const DID = new Set("built chose did kept left made put set took went wrote".split(" "));
/** A way around the work: "…, so I wrote the query by hand", "used buttons instead". */
const WORKED_AROUND = either(
  phrase("instead|instead of"),
  then(
    phrase("so i|and i"),
    word((token) => DID.has(token) || (token.endsWith("ed") && token !== "need")),
  ),
);
const GAVE_UP = phrase("i gave up|i've given up|i have given up|i had to give up");

// -- Naming the next step ----------------------------------------------------------------------

/**
 * Work the agent takes up on its own: looking, changing, running. Destructive or outward actions
 * (deploy, publish, push, delete, remove, drop, migrate, reset, send) are absent, so announcing one
 * never continues, and the note approves none. Entry forms: `verb`; `verb+a/b`, a verb that needs
 * one of these words after it; `verb!a/b`, a verb that is not work when one of these follows it
 * ("running into", "checking with", "trying my best").
 */
const WORK_ENTRIES = `
  add adjust apply audit begin build change check!with/in/back clean+up compare compile complete
  connect continue convert create debug diagnose edit examine explore extract fetch find finish fix
  format generate handle hook+up implement inspect install investigate lint look+at/into/over/through
  measure move open patch polish profile pull query read rebuild refactor refresh reload rename
  replace reproduce rerun!by re-run!by restart restyle retry review rewrite run!into/out/low/late/behind/by
  scaffold search set+up simplify split start style tackle test tidy+up trace try!my/our tweak
  type-check typecheck update verify wire work+on write
`;

interface WorkVerb {
  /** Words one of which must follow the verb. */
  readonly needs?: ReadonlySet<string>;
  /** Words after which the verb is not work. */
  readonly unless?: ReadonlySet<string>;
}

const WORK_VERBS = new Map<string, WorkVerb>(
  WORK_ENTRIES.trim()
    .split(/\s+/u)
    .map((entry) => {
      const [verb = entry, rule = "", words = ""] = entry.split(/([+!])/u);
      const set = new Set(words.split("/"));
      return [verb, rule === "+" ? { needs: set } : rule === "!" ? { unless: set } : {}];
    }),
);

/** Whether the words from `at` address the person: "you", "to you", "back with you". */
function towardPerson(words: readonly string[], at: number): boolean {
  let next = at;
  while (next < at + 2 && ["to", "with", "back"].includes(words[next] ?? "")) next += 1;
  return words[next] === "you";
}

/** A work verb, in its base or "-ing" form, with what must or must not follow it. */
function workVerb(form: "base" | "ing"): Rule {
  return (words, at) => {
    const token = words[at] ?? "";
    const verb = form === "base" ? token : ingBases(token).find((base) => WORK_VERBS.has(base));
    const entry = verb === undefined ? undefined : WORK_VERBS.get(verb);
    if (entry === undefined) return [];
    let end = at + 1;
    if (entry.needs !== undefined) {
      if (!entry.needs.has(words[end] ?? "")) return [];
      end += 1;
    }
    if (entry.unless?.has(words[end] ?? "") === true || towardPerson(words, end)) return [];
    return [end];
  };
}

/** "Let me", "I'm going to", "I'll go ahead and", with up to two words of timing around the verb. */
const ANNOUNCES = then(
  LEAD_IN,
  phrase("i'll|i will|let me|i'm going to|i am going to|i'm about to|i need to|i'm gonna"),
  several(phrase("now|next|then|first|also|just|quickly|finally|immediately|go ahead and"), 2),
  workVerb("base"),
);
/** "I'm restyling the sidebar." */
const UNDER_WAY = then(
  LEAD_IN,
  phrase("i'm|i am"),
  optional(phrase("now|currently|just|also|next")),
  workVerb("ing"),
);
const BARE_UNDER_WAY = then(LEAD_IN, workVerb("ing"));
