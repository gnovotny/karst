// Recorded answers (`rescore`): a client that answers each request from the calls a run recorded
// for the same case, matched by purpose and question ids, and makes no call. Arm A's own calls are
// matched first, then the other arms' (arm B2 asks the same per-target capability rounds), so a
// target that today's rule saves where the recorded arm A asked the form is answered too. A value
// question nobody recorded is answered no and listed in `assumed`; any other unrecorded request
// fails, and the run reads it as a fault. A reply carries the recorded call's usage. `perturb`
// changes the recorded candidate and capability answers: "no" (or "yes") reads every one the tie
// rule reads as unsure as no (or yes), so no tie is left for a reading rule to take; a number moves
// every one by that much, within 0 to 1, so answers near the tie band cross it and ties move
// within it.
// `changed`: hashes (`slotsRequestHash`) of requests today's facts send that the recorded run's
// facts did not; such a request is unrecorded whatever its purpose and ids.
import {
  CLASSIFIER_CONFIGURATION,
  CLASSIFIER_UNAVAILABLE_CODE,
  type ClassifierAnswer,
  type ClassifierClient,
} from "@karst/classifier/client";
import { CLASSIFIER_TIE_RULE, decideNoul } from "@karst/classifier/rounds";
import { runSlotsArm, type SlotsArm, type SlotsCall } from "./arms.js";
import { VALUE_MEMBER } from "./capture.js";
import { slotsRequestHash, type SlotsElementFactsFile, type SlotsFacts } from "./facts.js";
import type { SlotsRunRecord } from "./run.js";

const keyOf = (purpose: string, ids: readonly string[]) => `${purpose}\n${ids.join("\n")}`;

const NO: ClassifierAnswer = { type: "noul", noul: 0 };
const YES: ClassifierAnswer = { type: "noul", noul: 1 };
/** A candidate question, or a capability's membership on either path. */
const PERTURBED =
  /^(?:edit-candidate-|(?:.+-)?edit-cap-(?:label|prop|color|size|visibility|remove|move)$)/u;

export function recordedClient(
  calls: readonly SlotsCall[],
  assumed: string[],
  perturb?: "no" | "yes" | number,
  changed: ReadonlySet<string> = new Set(),
): ClassifierClient {
  const moved = (answer: ClassifierAnswer): ClassifierAnswer =>
    answer.type !== "noul" || perturb === undefined
      ? answer
      : typeof perturb === "number"
        ? { type: "noul", noul: Math.min(1, Math.max(0, answer.noul + perturb)) }
        : decideNoul(answer.noul, CLASSIFIER_TIE_RULE) !== "tie"
          ? answer
          : perturb === "no"
            ? NO
            : YES;
  const perturbed = (answers: NonNullable<SlotsCall["answers"]>) =>
    perturb === undefined
      ? answers
      : Object.fromEntries(
          Object.entries(answers).map(([id, answer]) => [
            id,
            PERTURBED.test(id) ? moved(answer) : answer,
          ]),
        );
  const answered = new Map<string, SlotsCall>();
  for (const call of calls) {
    const key = keyOf(call.purpose, call.ids);
    if (call.answers !== undefined && !answered.has(key)) answered.set(key, call);
  }
  return {
    configuration: CLASSIFIER_CONFIGURATION,
    ask: async (request) => {
      const ids = Object.keys(request.questions);
      if (changed.size > 0 && changed.has(slotsRequestHash(request)))
        return {
          ok: false,
          code: CLASSIFIER_UNAVAILABLE_CODE,
          reason: "invalid-response",
          message: `unrecorded: ${request.purpose} (${ids.length} questions) changed since the recording`,
        };
      const call = answered.get(keyOf(request.purpose, ids));
      const usage = call?.usage ?? { inputTokens: 0, outputTokens: 0 };
      if (call?.answers !== undefined)
        return { ok: true, model: "recorded", answers: perturbed(call.answers), usage };
      if (ids.length === 1 && ids[0] === VALUE_MEMBER) {
        assumed.push(`${request.purpose}: ${VALUE_MEMBER}`);
        return {
          ok: true,
          model: "recorded",
          answers: { [VALUE_MEMBER]: { type: "noul", noul: 0 } },
          usage,
        };
      }
      return {
        ok: false,
        code: CLASSIFIER_UNAVAILABLE_CODE,
        reason: "invalid-response",
        message: `unrecorded: ${request.purpose} (${ids.length} questions)`,
      };
    },
  };
}

/** The recorded answers of one run file by request hash, per case and repetition (`slotsRecordingKey`). */
export type SlotsRecording = ReadonlyMap<string, ReadonlyMap<string, SlotsCall>>;

export const slotsRecordingKey = (id: string, rep: number): string => `${id}\n${rep}`;

/**
 * The recorded answers of `records` by the hash of the request each answered. A record whose
 * calls carry no hash (recorded before `SlotsCall.sha256`) is run again by its own arm over its
 * own answers (`recordedClient`), and each call takes the hash of the request today's arm sends
 * at that point; the rerun must make the same calls in the same order, with the same answers, and
 * read the same, else the record adds nothing and is named in `problems`. `facts` must be the
 * facts the run answered.
 */
export async function slotsRecording(input: {
  readonly records: readonly SlotsRunRecord[];
  /** The scored arms that make no call of their own. */
  readonly derived: ReadonlySet<string>;
  readonly facts: SlotsFacts;
  readonly elementFacts?: SlotsElementFactsFile;
}): Promise<{ readonly recording: SlotsRecording; readonly problems: readonly string[] }> {
  const recording = new Map<string, Map<string, SlotsCall>>();
  const problems: string[] = [];
  for (const record of input.records) {
    if (input.derived.has(record.arm)) continue;
    const answered = record.run.calls.filter((call) => call.answers !== undefined);
    let hashed: readonly SlotsCall[] = answered;
    if (answered.some((call) => call.sha256 === undefined)) {
      const item = input.facts.cases[record.case];
      if (item === undefined) {
        problems.push(`${record.case} rep ${record.rep}: not in the facts`);
        continue;
      }
      const elements = input.elementFacts?.fixtures[item.fixture]?.elements;
      const rerun = await runSlotsArm({
        arm: record.arm as SlotsArm,
        client: recordedClient(record.run.calls, []),
        fixture: input.facts.fixtures[item.fixture],
        item,
        ...(elements === undefined ? {} : { elements }),
      });
      const shape = (calls: readonly SlotsCall[]) =>
        JSON.stringify(calls.map((call) => [call.purpose, call.ids, call.answers ?? null]));
      if (
        shape(rerun.calls) !== shape(record.run.calls) ||
        JSON.stringify(rerun.reading) !== JSON.stringify(record.run.reading)
      ) {
        problems.push(
          `${record.case} ${record.arm} rep ${record.rep}: today's arm does not replay the record`,
        );
        continue;
      }
      hashed = rerun.calls.filter((call) => call.answers !== undefined);
    }
    const key = slotsRecordingKey(record.case, record.rep);
    const into = recording.get(key) ?? new Map<string, SlotsCall>();
    recording.set(key, into);
    for (const call of hashed) if (!into.has(call.sha256!)) into.set(call.sha256!, call);
  }
  return { recording, problems };
}

/** Where a replaying client's answers came from. */
export interface SlotsReplayTally {
  recorded: number;
  shared: number;
  live: number;
}

/** Answers a live call of a replaying run gave, by `slotsRecordingKey` and request hash. */
export type SlotsSharedAnswers = Map<
  string,
  {
    readonly answers: Readonly<Record<string, ClassifierAnswer>>;
    readonly usage?: SlotsCall["usage"];
  }
>;

/**
 * Replay mode: a request whose bytes (`slotsRequestHash`) a recorded call of the same case and
 * repetition answered takes that answer; one a live call of this run already answered for the
 * same case and repetition (another arm's) takes that answer (`shared`); any other request goes
 * to `live`, and its answer joins `shared`. A reply carries the answering call's usage.
 */
export function replayingClient(input: {
  readonly recorded: ReadonlyMap<string, SlotsCall> | undefined;
  readonly shared: SlotsSharedAnswers;
  /** `slotsRecordingKey` of the case and repetition. */
  readonly key: string;
  readonly live: ClassifierClient;
  readonly tally: SlotsReplayTally;
}): ClassifierClient {
  const zero = { inputTokens: 0, outputTokens: 0 };
  return {
    configuration: input.live.configuration,
    ask: async (request) => {
      const sha = slotsRequestHash(request);
      const recorded = input.recorded?.get(sha);
      if (recorded?.answers !== undefined) {
        input.tally.recorded += 1;
        return {
          ok: true,
          model: "recorded",
          answers: recorded.answers,
          usage: recorded.usage ?? zero,
        };
      }
      const sharedKey = `${input.key}\n${sha}`;
      const shared = input.shared.get(sharedKey);
      if (shared !== undefined) {
        input.tally.shared += 1;
        return { ok: true, model: "shared", answers: shared.answers, usage: shared.usage ?? zero };
      }
      input.tally.live += 1;
      const result = await input.live.ask(request);
      if (result.ok)
        input.shared.set(sharedKey, {
          answers: result.answers,
          ...(result.usage === undefined ? {} : { usage: result.usage }),
        });
      return result;
    },
  };
}
