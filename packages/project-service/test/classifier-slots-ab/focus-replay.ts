// The focused round's replay (`replay-focus`): arm F's recorded runs driven through the real
// controller. Each run's recorded answers answer the controller by question id (scope questions as
// the capture answered them, so its candidate round is the facts'; anything unrecorded as the
// capture answers it). The controller's focused request must be the one arm F builds from the
// facts, byte for byte (by hash), and must settle where arm F's settled: a settled round goes on to
// its targets' capability rounds, where the replay stops the turn; one that does not settle asks
// the user's targets form. Replay a rescore of a run recorded under an older rule: arm F's
// `focus` is read from the record.
import {
  CLASSIFIER_CONFIGURATION,
  CLASSIFIER_UNAVAILABLE_CODE,
  type ClassifierAnswer,
  type ClassifierClient,
  type ClassifierQuestion,
  type ClassifierRequest,
} from "@karst/classifier/client";
import { EDIT_FOCUS_PURPOSE } from "@karst/classifier/rounds";
import { focusGroups, focusQuestion, packWith } from "./arms.js";
import { runSlotsTurn, VALUE_MEMBER } from "./capture.js";
import { SLOTS_SCOPE } from "./corpus.js";
import { slotsRequestHash, type SlotsFacts } from "./facts.js";
import { openSlotsProject, SLOTS_FIXTURES, type SlotsProject } from "./project.js";
import type { SlotsRunRecord } from "./run.js";

/** A question under a chosen target's key: `<key>-...`, the key a collection, instance, element or value. */
const TARGET_ID = /^((?:col|e|d)\d+|i:[a-z0-9]+)-/u;

/** What one replayed run found. */
export interface SlotsFocusReplay {
  readonly case: string;
  readonly rep: number;
  /** What arm F's focused round did: `none` when it asked none. */
  readonly recorded: "settled" | "unsettled" | "unfit" | "none";
  /** How many focused requests the controller sent. */
  readonly sent: number;
  /** Whether the one it sent is arm F's, byte for byte. */
  readonly same?: boolean;
  /** Empty when the controller agrees with arm F. */
  readonly problems: readonly string[];
}

/**
 * A client answering every question by its id from `calls`, else as the capture does, recording
 * the requests; after a focused request, the first one but the value question is refused, which
 * ends the turn unsaved.
 */
function replayClient(
  calls: SlotsRunRecord["run"]["calls"],
  scope: RegExp | null,
): {
  readonly client: ClassifierClient;
  readonly requests: ClassifierRequest[];
  readonly after: ClassifierRequest[];
} {
  const byId = new Map<string, ClassifierAnswer>();
  for (const call of calls)
    for (const [id, answer] of Object.entries(call.answers ?? {}))
      if (!byId.has(id)) byId.set(id, answer);
  const requests: ClassifierRequest[] = [];
  const after: ClassifierRequest[] = [];
  const fallback = (question: ClassifierQuestion): ClassifierAnswer => {
    if (question.type === "noul") return { type: "noul", noul: 0 };
    const keys = Object.keys(question.criteria);
    const key = ["edit", "nothing", "none"].find((option) => keys.includes(option)) ?? keys[0]!;
    return {
      type: "choice",
      choice: key,
      confidence: 1,
      probabilities: Object.fromEntries(keys.map((option) => [option, option === key ? 1 : 0])),
    };
  };
  return {
    requests,
    after,
    client: {
      configuration: CLASSIFIER_CONFIGURATION,
      async ask(request) {
        if (
          requests.some((asked) => asked.purpose === EDIT_FOCUS_PURPOSE) &&
          Object.keys(request.questions).some((id) => id !== VALUE_MEMBER)
        ) {
          after.push(request);
          return {
            ok: false,
            code: CLASSIFIER_UNAVAILABLE_CODE,
            reason: "invalid-response",
            message: "the replay stops after the focused round",
          };
        }
        requests.push(request);
        const answers = Object.fromEntries(
          Object.entries(request.questions).map(([id, question]) => [
            id,
            id.startsWith("scope:")
              ? { type: "noul" as const, noul: scope?.test(id) === true ? 1 : 0 }
              : (byId.get(id) ?? fallback(question)),
          ]),
        );
        return { ok: true, model: "recorded", answers, usage: { inputTokens: 0, outputTokens: 0 } };
      },
    },
  };
}

/** Arm F's runs in `records` replayed through the controller over `facts`' fixture projects. */
export async function replaySlotsFocus(
  facts: SlotsFacts,
  records: readonly SlotsRunRecord[],
  requestOf: (id: string) => string,
  onRun?: (replay: SlotsFocusReplay) => void,
): Promise<SlotsFocusReplay[]> {
  const out: SlotsFocusReplay[] = [];
  const runs = records.filter((record) => record.arm === "F");
  for (const fixture of SLOTS_FIXTURES) {
    const mine = runs.filter((record) => facts.cases[record.case]?.fixture === fixture);
    if (mine.length === 0) continue;
    let project: SlotsProject = await openSlotsProject(fixture);
    try {
      for (const record of mine) {
        const item = facts.cases[record.case]!;
        const { client, requests, after } = replayClient(record.run.calls, SLOTS_SCOPE[fixture]);
        const before = JSON.stringify(project.basis());
        const outcome = await runSlotsTurn(project, client, requestOf(record.case));
        // A turn that saved changed the project the next run reads: start it again.
        if (JSON.stringify(project.basis()) !== before) {
          await project.close();
          project = await openSlotsProject(fixture);
        }
        const focused = requests.filter((request) => request.purpose === EDIT_FOCUS_PURPOSE);
        const focus = record.run.focus;
        const recorded: SlotsFocusReplay["recorded"] = focus?.outcome ?? "none";
        const problems: string[] = [];
        let same: boolean | undefined;
        if (recorded === "none" || recorded === "unfit") {
          if (focused.length > 0)
            problems.push(`the controller asked a focused round arm F (${recorded}) did not`);
        } else if (focused.length !== 1) {
          problems.push(`the controller sent ${focused.length} focused requests, arm F one`);
        } else {
          const base = focus!.base;
          const groups = focusGroups(
            facts.fixtures[fixture],
            base.kind === "ask" ? base.offered : [],
          )!;
          const questions = groups.map(
            (group) => [group.id, focusQuestion(facts.fixtures[fixture], group)] as const,
          );
          const packed = packWith(CLASSIFIER_CONFIGURATION, item.state, questions);
          if ("unfit" in packed) problems.push("arm F's focused questions do not fit");
          else {
            same =
              slotsRequestHash({
                purpose: EDIT_FOCUS_PURPOSE,
                state: packed.state,
                questions: Object.fromEntries(questions),
              }) === slotsRequestHash(focused[0]!);
            if (!same) problems.push("the controller's focused request is not arm F's");
          }
          const form =
            outcome.pending?.form.kind === "input" && outcome.pending.form.step === "targets";
          if (recorded === "unsettled" && !form)
            problems.push(`arm F's round did not settle; the controller: ${outcome.summary}`);
          if (recorded === "settled") {
            // The settled targets' own rounds come next, each id under its target's key.
            const asked = new Set(
              (after[0] === undefined ? [] : Object.keys(after[0].questions)).flatMap(
                (id) => TARGET_ID.exec(id)?.[1] ?? [],
              ),
            );
            const targets = record.run.readTargets ?? [];
            if (asked.size === 0 || [...asked].some((key) => !targets.includes(key)))
              problems.push(
                `arm F settled on ${targets.join(", ")}; the controller next asked ${after[0] === undefined ? outcome.summary : Object.keys(after[0].questions).join(", ")}`,
              );
          }
        }
        const replay: SlotsFocusReplay = {
          case: record.case,
          rep: record.rep,
          recorded,
          sent: focused.length,
          ...(same === undefined ? {} : { same }),
          problems,
        };
        out.push(replay);
        onRun?.(replay);
      }
    } finally {
      await project.close();
    }
  }
  return out;
}
