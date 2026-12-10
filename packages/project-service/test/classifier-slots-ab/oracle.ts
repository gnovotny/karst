// The scripted answers (`--scripted`, `--dry-run`, tests): what a classifier that reads every
// question as its label says would answer, sent through the real client over an injected fetch.
// No network. A target the label leaves open between same-looking candidates is answered as a
// tie, but on the single path's target question as the first of them: its look-alike form lists
// the rest.
import {
  createClassifierClient,
  type ClassifierAnswer,
  type ClassifierClient,
} from "@karst/classifier/client";
import { EDIT_PAGE_ID } from "@karst/classifier/page-targets";
import {
  EDIT_COUNT_ID,
  EDIT_COUNT_MORE,
  EDIT_COUNTS,
  EDIT_NONE,
  EDIT_TARGET_TIER_IDS,
} from "@karst/classifier/rounds";
import { apiKeySelection } from "../helpers/api-key-selection.js";
import { FOCUS_NONE, SLOT_KEEP } from "./arms.js";
import { SLOTS_PAGE, SLOTS_SCOPE } from "./corpus.js";
import type { SlotsCaseFacts } from "./facts.js";
import { slotsPair, type SlotsLabel } from "./labels.js";

type WireQuestion = {
  readonly type: string;
  readonly instructions: string;
  readonly criteria?: Record<string, unknown>;
};

const noul = (value: number): ClassifierAnswer => ({ type: "noul", noul: value });
function choice(keys: readonly string[], picked: readonly string[]): ClassifierAnswer {
  const share = 1 / picked.length;
  return {
    type: "choice",
    choice: picked[0]!,
    confidence: share,
    probabilities: Object.fromEntries(keys.map((key) => [key, picked.includes(key) ? share : 0])),
  };
}

/** The label's answer to one question, by its id. */
export function oracleAnswer(
  label: SlotsLabel,
  item: SlotsCaseFacts,
  id: string,
  question: WireQuestion,
): ClassifierAnswer {
  const clear = new Set(
    label.changes.flatMap((change) => (change.keys.length === 1 ? change.keys : [])),
  );
  const open = new Set(
    label.changes.flatMap((change) => (change.keys.length > 1 ? change.keys : [])),
  );
  const keys = Object.keys(question.criteria ?? {});
  if (id === "edit-several") return noul(label.changes.length > 1 ? 1 : 0);
  if (id.startsWith("scope:")) return noul(SLOTS_SCOPE[item.fixture]?.test(id) === true ? 1 : 0);
  if (id.startsWith("edit-candidate-")) {
    const key = id.slice("edit-candidate-".length);
    return noul(clear.has(key) ? 1 : open.has(key) ? 0.5 : 0);
  }
  if (id === EDIT_COUNT_ID) {
    const count = label.changes.length;
    return choice(keys, [count > EDIT_COUNTS.length ? EDIT_COUNT_MORE : EDIT_COUNTS[count - 1]!]);
  }
  // The single path's target tiers: the label's target, the first of same-looking ones (whose
  // look-alikes the form then lists), else none. The page question names the case's page.
  if (EDIT_TARGET_TIER_IDS.includes(id)) {
    const wanted = label.changes[0]!.keys.find((key) => keys.includes(key));
    return choice(keys, [wanted ?? EDIT_NONE]);
  }
  if (id === EDIT_PAGE_ID) {
    const page = keys.find((key) =>
      String(question.criteria![key]).startsWith(`The page ${SLOTS_PAGE[item.fixture]},`),
    );
    return choice(keys, [page ?? EDIT_NONE]);
  }
  // The focused round: the label's target among the options, else its same-looking ones (a tie),
  // else none.
  if (id.startsWith("edit-focus-")) {
    const wanted = keys.filter((key) => clear.has(key));
    const alike = keys.filter((key) => open.has(key));
    return choice(
      keys,
      wanted.length > 0 ? wanted.slice(0, 1) : alike.length > 0 ? alike : [FOCUS_NONE],
    );
  }
  const whole = /^edit-cap-([a-z]+)$/u.exec(id);
  if (whole !== null)
    return noul(label.changes.some((change) => change.actions.includes(whole[1] as never)) ? 1 : 0);
  const member = /^(.+)-edit-cap-([a-z]+)$/u.exec(id);
  if (member !== null) {
    const [, key, action] = member;
    return noul(
      label.changes.some(
        (change) => change.keys.includes(key!) && change.actions.includes(action as never),
      )
        ? 1
        : 0,
    );
  }
  const slot = /^slot-(\d+)$/u.exec(id);
  if (slot !== null) {
    const index = Number(slot[1]) - 1;
    // Arm B's options are pairs, B2's candidates: the sequence of each, ties as alternatives.
    const pairs = !question.instructions.includes("Select requested thing to change")
      ? label.changes.flatMap((change) =>
          change.actions.map((action) => change.keys.map((key) => slotsPair(key, action))),
        )
      : label.changes.map((change) => [...change.keys]);
    const wanted = (pairs[index] ?? [SLOT_KEEP]).filter((key) => keys.includes(key));
    return choice(keys, wanted.length === 0 ? [SLOT_KEEP] : wanted);
  }
  if (question.type === "noul") return noul(0);
  // The setting questions (a recorded yes asks the first in a replay): the first, none where the
  // label gives the target no setting, as the live answers were; else the first of the label's
  // settings it lists, or its first stated option. Each one after: the first of the label's
  // settings it lists, else nothing else.
  const setting = /^(?:(.+)-)?edit-prop-value(-\d+)?$/u.exec(id);
  if (setting !== null) {
    const changes = label.changes.filter(
      (change) =>
        change.actions.includes("prop") &&
        (setting[1] === undefined || change.keys.includes(setting[1])),
    );
    if (changes.length === 0) return choice(keys, [setting[2] === undefined ? "none" : "nothing"]);
    const listed = changes
      .flatMap((change) => change.settings ?? [])
      .flatMap((named) => {
        const at = named.indexOf(" ");
        const start = `${named.slice(0, at)} = ${named.slice(at + 1)} (now `;
        return keys.filter((key) => String(question.criteria![key]).startsWith(start));
      });
    if (listed.length > 0) return choice(keys, [listed[0]!]);
    if (setting[2] !== undefined) return choice(keys, ["nothing"]);
  }
  // An argument or other Choice: its first stated option.
  return choice(keys, [keys.find((key) => key !== "none" && key !== "other") ?? keys[0]!]);
}

/** A client whose answers are the label's, or `overrides` by question id. */
export function oracleClient(
  label: SlotsLabel,
  item: SlotsCaseFacts,
  /** Answers by question id that replace the label's (tests). */
  overrides: Readonly<Record<string, ClassifierAnswer>> = {},
): ClassifierClient {
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(init!.body as string) as { questions: Record<string, WireQuestion> };
    const answers = Object.fromEntries(
      Object.entries(body.questions).map(([id, question]) => [
        id,
        overrides[id] ?? oracleAnswer(label, item, id, question),
      ]),
    );
    return new Response(
      JSON.stringify({
        model: "jev-1.13.0",
        answers,
        usage: { input_tokens: 0, output_tokens: 0 },
      }),
      { status: 200 },
    );
  }) as typeof globalThis.fetch;
  return createClassifierClient({
    selection: apiKeySelection("slots-ab-oracle"),
    fetch,
    egressAvailable: true,
  });
}
