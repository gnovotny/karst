// Context selection: before a user prompt
// reaches Pi, collect candidate guidance sections and program declarations, ask the classifier which would
// help with the message, and attach the selected ones after the verbatim message.
//
// Code enumerates and the classifier judges. Code only bounds the offer: when there are
// more candidates than one request takes, candidates whose names share a word with the message are
// offered first. The classifier reads the user's original text; spell check never applies to helpers.
//
// A failure never blocks the prompt: the caller sends it unchanged. Only cancellation (Stop or
// Abort while selecting) stops it.
import {
  augmentClassifierPrompt,
  classifierContextBlock as sharedClassifierContextBlock,
  stripClassifierContextBlock,
} from "@karst/chat/classifier-context-block";
import type { GuidanceServing } from "@karst/authoring-surface/guidance-serving";
import {
  ownSourceTargetV1,
  type SourceTargetV1,
} from "@karst/authoring-surface/source-target-contract";

import {
  peekSourceCandidatesV1,
  type SourceCandidatesPeekV1,
  type SourceCandidateV1,
} from "@karst/authoring-surface/source-candidates";
import {
  packClassifierRequests,
  type ClassifierAnswer,
  type ClassifierClient,
  type ClassifierQuestion,
  type ClassifierUnavailableReason,
} from "./client.js";

/** Candidates offered: one Noul each, packed into as many classifier requests as its limits need. */
export const CLASSIFIER_CONTEXT_CANDIDATE_LIMIT = 48;
/** Selections attached to the prompt. */
export const CLASSIFIER_CONTEXT_MAX_SELECTIONS = 5;
/** A candidate is selected at or above this Noul. */
const CLASSIFIER_CONTEXT_SELECTED_MIN = 0.5;
/** Excerpt bound in UTF-16 code units, for the question and the block. */
const CLASSIFIER_CONTEXT_EXCERPT_CHARS = 240;
/**
 * A topic with more sections than this is an index (the catalog, one section per entry): its
 * sections are scored by their last name segment only, `/full` variants are dropped, they are
 * offered only on a name match, and at most `CLASSIFIER_CONTEXT_INDEX_TOPIC_MAX_OFFERS` of them.
 */
const CLASSIFIER_CONTEXT_FILL_TOPIC_MAX_SECTIONS = 32;
export const CLASSIFIER_CONTEXT_INDEX_TOPIC_MAX_OFFERS = 8;
/** How long program candidates may take before the selection goes on with guidance only. */
const CLASSIFIER_CONTEXT_PROGRAM_DEADLINE_MS = 2_000;
/**
 * Upper bound of the attached block in UTF-16 code units. Every entry is bounded (title, location
 * and excerpt), so the block stays under this by construction.
 */
export const CLASSIFIER_CONTEXT_BLOCK_MAX_CHARS = 4096;

const TITLE_CHARS = 160;
const LOCATION_CHARS = 200;
export interface ClassifierContextCandidate {
  /** The Noul question id: `c1`, `c2`, … in offer order. */
  readonly key: string;
  readonly kind: "guidance" | "component" | "declaration";
  /** Guidance: `topic / section`. Program: the component or bound names. */
  readonly title: string;
  /** Guidance: the `get_guidance` arguments. Program: the module path (and owning component). */
  readonly location: string;
  readonly excerpt: string;
}

/** Where the candidates come from; each source is optional. */
export interface ClassifierContextSources {
  /** The guidance the conversation's agent is served by `get_guidance`. */
  readonly guidance?: Pick<GuidanceServing, "topics" | "serve">;
  /**
   * The conversation's components and declarations, read without changing its working draft.
   * Undefined when they are unavailable: a dirty draft, no semantic proof, or no source target.
   */
  readonly program?: (input: {
    readonly sessionId: string;
    readonly programId?: string;
  }) => Promise<readonly SourceCandidateV1[] | undefined>;
}

type ClassifierContextSkipReason = "no-candidates" | "nothing-selected" | "classifier-unavailable";

/** What one selection did; small enough to keep with the turn (the trace view renders it). */
interface ClassifierContextTrace {
  readonly offered: number;
  /** Candidates beyond the request bound that were not offered. */
  readonly omitted: number;
  /** Why program candidates were not offered, when they were not. */
  readonly program: "offered" | "unavailable" | "timed-out" | "none";
  readonly selected: readonly {
    readonly key: string;
    readonly title: string;
    readonly probability: number;
  }[];
}

export type ClassifierContextSelection =
  | {
      readonly kind: "augmented";
      readonly prompt: string;
      readonly block: string;
      readonly trace: ClassifierContextTrace;
    }
  | {
      readonly kind: "unchanged";
      readonly reason: ClassifierContextSkipReason;
      readonly trace: ClassifierContextTrace;
      /** Present for `classifier-unavailable`. */
      readonly unavailable?: {
        readonly reason: ClassifierUnavailableReason;
        readonly message: string;
      };
    }
  | { readonly kind: "cancelled" };

interface Offer {
  readonly kind: ClassifierContextCandidate["kind"];
  readonly title: string;
  readonly location: string;
  readonly excerpt: () => string;
  /** Lowercased words of the candidate's name. */
  readonly words: ReadonlySet<string>;
  /** Offered without a name match when the bound allows. */
  readonly fill: boolean;
  /** An index topic's name: at most `CLASSIFIER_CONTEXT_INDEX_TOPIC_MAX_OFFERS` offers share it. */
  readonly index?: string;
}

const STOP_WORDS: ReadonlySet<string> = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "into",
  "onto",
  "when",
  "then",
  "than",
  "them",
  "they",
  "there",
  "their",
  "here",
  "have",
  "has",
  "had",
  "make",
  "add",
  "use",
  "using",
  "show",
  "want",
  "need",
  "please",
  "can",
  "could",
  "would",
  "should",
  "will",
  "all",
  "any",
  "each",
  "every",
  "some",
  "not",
  "but",
  "are",
  "was",
  "were",
  "its",
  "our",
  "your",
  "you",
  "out",
  "new",
  "get",
  "set",
]);

/** Name words: camelCase and separators split, lowercased, a trailing plural `s` dropped. */
function classifierContextWords(text: string): Set<string> {
  const words = new Set<string>();
  for (const raw of text
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)) {
    if (raw.length < 3 || STOP_WORDS.has(raw)) continue;
    words.add(raw.length > 3 && raw.endsWith("s") ? raw.slice(0, -1) : raw);
  }
  return words;
}

function bounded(text: string, limit: number): string {
  if (text.length <= limit) return text;
  let end = limit - 1;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${text.slice(0, end)}…`;
}

/** Prose of a guidance section: headings dropped, whitespace collapsed, bounded. */
function guidanceExcerpt(text: string): string {
  const prose = text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join(" ")
    .replace(/\s+/gu, " ")
    .trim();
  return bounded(prose, CLASSIFIER_CONTEXT_EXCERPT_CHARS);
}

function guidanceOffers(guidance: NonNullable<ClassifierContextSources["guidance"]>): Offer[] {
  const offers: Offer[] = [];
  for (const topic of guidance.topics) {
    const index = topic.sections.length > CLASSIFIER_CONTEXT_FILL_TOPIC_MAX_SECTIONS;
    for (const section of topic.sections) {
      if (index && section.endsWith("/full")) continue;
      offers.push({
        kind: "guidance",
        title: bounded(`${topic.topic} / ${section}`, TITLE_CHARS),
        location: bounded(
          `get_guidance topic ${JSON.stringify(topic.topic)} section ${JSON.stringify(section)}`,
          LOCATION_CHARS,
        ),
        excerpt: () => {
          const served = guidance.serve(topic.topic, section);
          return "text" in served ? guidanceExcerpt(served.text) : "";
        },
        words: classifierContextWords(
          index ? section.slice(section.lastIndexOf("/") + 1) : `${topic.topic} ${section}`,
        ),
        fill: !index,
        ...(index ? { index: topic.topic } : {}),
      });
    }
  }
  return offers;
}

function programOffers(candidates: readonly SourceCandidateV1[]): Offer[] {
  return candidates.flatMap((candidate): Offer[] => {
    if (candidate.kind === "jsx-site" || candidate.kind === "route") return [];
    const owner = candidate.component === undefined ? "" : ` inside ${candidate.component.name}`;
    return [
      {
        kind: candidate.kind,
        title: bounded(candidate.label, TITLE_CHARS),
        location: bounded(`${candidate.module.path}${owner}`, LOCATION_CHARS),
        excerpt: () => bounded(candidate.excerpt, CLASSIFIER_CONTEXT_EXCERPT_CHARS),
        words: classifierContextWords(candidate.label),
        fill: true,
      },
    ];
  });
}

/**
 * The offer: candidates sharing a name word with the message first (more shared words first),
 * then the remaining fill candidates, each group in source order (program, then guidance topics),
 * up to `limit`, with at most `CLASSIFIER_CONTEXT_INDEX_TOPIC_MAX_OFFERS` per index topic. Deterministic
 * for equal inputs.
 */
function shortlistClassifierContext(
  message: string,
  offers: readonly Offer[],
  limit = CLASSIFIER_CONTEXT_CANDIDATE_LIMIT,
): {
  readonly offered: readonly Offer[];
  readonly omitted: number;
} {
  const asked = classifierContextWords(message);
  const scored = offers.map((offer, index) => ({
    offer,
    index,
    score: [...offer.words].filter((word) => asked.has(word)).length,
  }));
  const eligible = scored.filter((entry) => entry.score > 0 || entry.offer.fill);
  eligible.sort((left, right) => right.score - left.score || left.index - right.index);
  const perIndex = new Map<string, number>();
  const offered: Offer[] = [];
  for (const { offer } of eligible) {
    if (offered.length === limit) break;
    if (offer.index !== undefined) {
      const count = perIndex.get(offer.index) ?? 0;
      if (count === CLASSIFIER_CONTEXT_INDEX_TOPIC_MAX_OFFERS) continue;
      perIndex.set(offer.index, count + 1);
    }
    offered.push(offer);
  }
  return { offered, omitted: offers.length - offered.length };
}

function question(candidate: ClassifierContextCandidate): ClassifierQuestion {
  const kind =
    candidate.kind === "guidance"
      ? "Guidance section"
      : candidate.kind === "component"
        ? "Component"
        : "Declaration";
  return {
    type: "noul",
    instructions:
      "The state is a user's message to an agent that edits an application. Would the agent need the item " +
      `below to carry out that message?\n${kind} ${candidate.title} (${candidate.location}):\n${candidate.excerpt}`,
    criteria: {
      true: "The agent needs this item for the message",
      false: "This item does not matter for the message",
    },
  };
}

/** The delimited block (`@karst/chat/classifier-context-block`): a note, then one bounded entry per selection. */
export function classifierContextBlock(selected: readonly ClassifierContextCandidate[]): string {
  return sharedClassifierContextBlock(selected);
}

export { augmentClassifierPrompt, stripClassifierContextBlock };

/**
 * Program candidates, or undefined when they failed; `timed-out` past the deadline. An abort
 * settles it at once (the caller then reports `cancelled`). The read itself is not interrupted:
 * it only reads.
 */
async function raceProgram(
  read: Promise<readonly SourceCandidateV1[] | undefined>,
  signal: AbortSignal,
  deadlineMs: number,
): Promise<readonly SourceCandidateV1[] | undefined | "timed-out"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const stopped = new Promise<"timed-out" | undefined>((resolve) => {
    timer = setTimeout(() => resolve("timed-out"), deadlineMs);
    onAbort = () => resolve(undefined);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([read.catch(() => undefined), stopped]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort!);
  }
}

/**
 * The runtime's program source: the conversation's target (its program, else the project
 * target when the standard tools use it) read with `peek` under the Pi session id, the
 * attachment key Pi's tools use. `owner` is undefined before the project session is ready.
 */
export function createClassifierContextProgramSource(input: {
  readonly owner: () =>
    | ((target: SourceTargetV1) => {
        readonly coordinator: SourceCandidatesPeekV1;
      })
    | undefined;
  readonly projectTarget: boolean;
}): NonNullable<ClassifierContextSources["program"]> {
  return async ({ sessionId, programId }) => {
    const owner = input.owner();
    const target: SourceTargetV1 | undefined =
      programId !== undefined
        ? { kind: "program", programId }
        : input.projectTarget
          ? { kind: "project" }
          : undefined;
    if (owner === undefined || target === undefined) return undefined;
    return peekSourceCandidatesV1(owner(ownSourceTargetV1(target)).coordinator, sessionId);
  };
}

/**
 * Select context for `message`. Never throws for a classifier or candidate failure: those come back
 * `unchanged`. `cancelled` exactly when `signal` aborted before the selection settled.
 */
export async function selectClassifierContext(input: {
  readonly message: string;
  readonly sessionId: string;
  readonly programId?: string;
  readonly sources: ClassifierContextSources;
  readonly client: ClassifierClient;
  readonly signal: AbortSignal;
  /** Defaults to `CLASSIFIER_CONTEXT_PROGRAM_DEADLINE_MS`. */
  readonly programDeadlineMs?: number;
}): Promise<ClassifierContextSelection> {
  const { sources, signal } = input;
  const read =
    sources.program === undefined
      ? undefined
      : await raceProgram(
          sources.program({
            sessionId: input.sessionId,
            ...(input.programId === undefined ? {} : { programId: input.programId }),
          }),
          signal,
          input.programDeadlineMs ?? CLASSIFIER_CONTEXT_PROGRAM_DEADLINE_MS,
        );
  if (signal.aborted) return { kind: "cancelled" };
  const program = read === "timed-out" ? undefined : read;
  const fromProgram = program === undefined ? [] : programOffers(program);
  const offers = [
    ...fromProgram,
    ...(sources.guidance === undefined ? [] : guidanceOffers(sources.guidance)),
  ];
  const { offered, omitted } = shortlistClassifierContext(input.message, offers);
  const candidates: ClassifierContextCandidate[] = offered.map((offer, index) => ({
    key: `c${String(index + 1)}`,
    kind: offer.kind,
    title: offer.title,
    location: offer.location,
    excerpt: offer.excerpt(),
  }));
  const trace = (selected: ClassifierContextTrace["selected"] = []): ClassifierContextTrace => ({
    offered: candidates.length,
    omitted,
    program:
      read === "timed-out"
        ? "timed-out"
        : program === undefined
          ? "unavailable"
          : fromProgram.length === 0
            ? "none"
            : "offered",
    selected,
  });
  if (candidates.length === 0)
    return { kind: "unchanged", reason: "no-candidates", trace: trace() };

  const questions = new Map(candidates.map((candidate) => [candidate.key, question(candidate)]));
  const packed = packClassifierRequests(input.client.configuration, input.message, [...questions]);
  if ("unfit" in packed) {
    return {
      kind: "unchanged",
      reason: "classifier-unavailable",
      trace: trace(),
      unavailable: {
        reason: "over-limit",
        message:
          packed.unfit === "state"
            ? "the message leaves no room for a question within the classifier's limits"
            : `candidate ${packed.id} does not fit a classifier request alone`,
      },
    };
  }
  const answers: Record<string, ClassifierAnswer> = {};
  for (const [index, keys] of packed.chunks.entries()) {
    const result = await input.client.ask({
      purpose: packed.chunks.length === 1 ? "context-selection" : `context-selection-${index + 1}`,
      state: input.message,
      questions: Object.fromEntries(keys.map((key) => [key, questions.get(key)!])),
      signal,
    });
    if (signal.aborted) return { kind: "cancelled" };
    if (!result.ok) {
      return {
        kind: "unchanged",
        reason: "classifier-unavailable",
        trace: trace(),
        unavailable: { reason: result.reason, message: result.message },
      };
    }
    Object.assign(answers, result.answers);
  }
  const ranked = candidates
    .map((candidate, index) => {
      const answer = answers[candidate.key];
      return { candidate, index, probability: answer?.type === "noul" ? answer.noul : 0 };
    })
    .filter((entry) => entry.probability >= CLASSIFIER_CONTEXT_SELECTED_MIN)
    .sort((left, right) => right.probability - left.probability || left.index - right.index)
    .slice(0, CLASSIFIER_CONTEXT_MAX_SELECTIONS);
  const selected = ranked.map(({ candidate, probability }) => ({
    key: candidate.key,
    title: candidate.title,
    probability,
  }));
  if (ranked.length === 0) return { kind: "unchanged", reason: "nothing-selected", trace: trace() };
  const block = classifierContextBlock(ranked.map((entry) => entry.candidate));
  return {
    kind: "augmented",
    prompt: augmentClassifierPrompt(input.message, block),
    block,
    trace: trace(selected),
  };
}
