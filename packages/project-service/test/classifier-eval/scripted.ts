// Scripted classifier answers for deterministic replays (CI). A script stands in for the model: it answers
// every question of a request through the real classifier client and an injected fetch, so the request
// envelope, validation and the controller's reading are the shipped ones. A script is not a
// measurement; it encodes what a classifier answer would be so the replay and classifier can be tested.
import {
  createClassifierClient,
  CLASSIFIER_CONFIGURATION,
  type ClassifierClient,
  type ClassifierConfiguration,
} from "@karst/classifier/client";
import { apiKeySelection } from "../helpers/api-key-selection.js";

const CLASSIFIER_EVAL_SCRIPTS_FORMAT = "karst-classifier-eval-scripts-v1" as const;

interface ClassifierEvalScriptRule {
  /** A regular expression (Unicode) over the question's instructions. */
  readonly question: string;
  /** Choice: an option key, an exact criterion, or a regular expression over the criterion. */
  readonly pick?: string;
  /** Noul: the answer. */
  readonly yes?: boolean;
  /** Choice: two options answered 0.4 / 0.35, a tie under the default rule. */
  readonly tie?: readonly [string, string];
}

export interface ClassifierEvalScript {
  /** Request kind: `new` (default), `unsupported` or `answer`. */
  readonly kind?: string;
  /** Leftover check: `nothing` (default), `unlisted`, or the span text. */
  readonly leftover?: string;
  /** Construction labels answered yes, e.g. "RecordList of projects". */
  readonly members?: readonly string[];
  readonly rules?: readonly ClassifierEvalScriptRule[];
  /** Why the script answers as it does (an intended miss names its class here). */
  readonly note?: string;
}

export interface ClassifierEvalScripts {
  readonly format: typeof CLASSIFIER_EVAL_SCRIPTS_FORMAT;
  readonly scripts: Readonly<Record<string, ClassifierEvalScript>>;
}

export function ownClassifierEvalScripts(value: unknown): ClassifierEvalScripts {
  const row = value as Partial<ClassifierEvalScripts> | null;
  if (
    row === null ||
    typeof row !== "object" ||
    row.format !== CLASSIFIER_EVAL_SCRIPTS_FORMAT ||
    typeof row.scripts !== "object" ||
    row.scripts === null
  )
    throw new TypeError(`scripts must be a ${CLASSIFIER_EVAL_SCRIPTS_FORMAT} object`);
  for (const [id, script] of Object.entries(row.scripts)) {
    for (const rule of script.rules ?? []) {
      try {
        new RegExp(rule.question, "u");
      } catch {
        throw new TypeError(`scripts.${id}: invalid question pattern ${rule.question}`);
      }
      if ([rule.pick, rule.yes, rule.tie].filter((item) => item !== undefined).length !== 1)
        throw new TypeError(`scripts.${id}: a rule takes exactly one of pick, yes or tie`);
    }
  }
  return row as ClassifierEvalScripts;
}

type Criteria = Readonly<Record<string, string | null>>;
interface Question {
  readonly type: "choice" | "noul";
  readonly instructions: string;
  readonly criteria?: Criteria;
}

function keyFor(criteria: Criteria, pick: string): string {
  if (Object.hasOwn(criteria, pick)) return pick;
  const exact = Object.entries(criteria).find(([, criterion]) => criterion === pick);
  if (exact !== undefined) return exact[0];
  const pattern = new RegExp(pick, "u");
  const found = Object.entries(criteria).find(([key, criterion]) => pattern.test(criterion ?? key));
  if (found === undefined)
    throw new Error(`scripted classifier: no option ${pick} in ${JSON.stringify(criteria)}`);
  return found[0];
}

function choice(criteria: Criteria, probabilities: Record<string, number>) {
  const keys = Object.keys(criteria);
  const given = Object.values(probabilities).reduce((sum, value) => sum + value, 0);
  const rest = keys.filter((key) => !Object.hasOwn(probabilities, key));
  const all = Object.fromEntries(
    keys.map((key) => [
      key,
      probabilities[key] ?? (rest.length === 0 ? 0 : (1 - given) / rest.length),
    ]),
  );
  const top = Object.entries(all).sort((left, right) => right[1] - left[1])[0]![0];
  return { type: "choice", choice: top, confidence: all[top], probabilities: all };
}

/** One question's scripted answer. Unruled questions take the defaults a correct, unremarkable answer would. */
function scriptedAnswer(script: ClassifierEvalScript, question: Question): unknown {
  const rule = script.rules?.find((row) =>
    new RegExp(row.question, "u").test(question.instructions),
  );
  if (question.type === "noul") {
    const member = /building block: (.+?)(?: \(|\?$)/u.exec(question.instructions)?.[1] ?? "";
    const wanted = rule?.yes !== undefined ? rule.yes : (script.members ?? []).includes(member);
    return { type: "noul", noul: wanted ? 0.95 : 0.03 };
  }
  const criteria = question.criteria ?? {};
  if (rule?.tie !== undefined)
    return choice(criteria, {
      [keyFor(criteria, rule.tie[0])]: 0.4,
      [keyFor(criteria, rule.tie[1])]: 0.35,
    });
  let key: string;
  if (rule?.pick !== undefined) key = keyFor(criteria, rule.pick);
  else if (question.instructions === "What is the latest message doing?")
    key = script.kind ?? "new";
  else if (question.instructions.includes("building_blocks can do")) {
    const leftover = script.leftover ?? "nothing";
    key =
      leftover === "nothing" || leftover === "unlisted"
        ? leftover
        : keyFor(criteria, `^${leftover.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}$`);
  } else if (Object.hasOwn(criteria, "keep")) key = "keep";
  else if (Object.hasOwn(criteria, "none")) key = "none";
  else key = Object.keys(criteria)[0]!;
  return choice(criteria, { [key]: 0.9 });
}

/** A classifier client whose transport answers from `script`; the shipped client validates every response. */
export function scriptedClassifierClient(
  script: ClassifierEvalScript,
  configuration: ClassifierConfiguration = CLASSIFIER_CONFIGURATION,
): { readonly client: ClassifierClient; readonly errors: string[] } {
  const errors: string[] = [];
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(init!.body as string) as { questions: Record<string, Question> };
    let answers: Record<string, unknown>;
    try {
      answers = Object.fromEntries(
        Object.entries(body.questions).map(([id, question]) => [
          id,
          scriptedAnswer(script, question),
        ]),
      );
    } catch (error) {
      // A script naming no existing option is a corpus error: the client sees an unusable response
      // (classifier unavailable) and the replay reports the case as an error with this message.
      errors.push(error instanceof Error ? error.message : String(error));
      return new Response("{}", { status: 500 });
    }
    return new Response(
      JSON.stringify({
        model: "jev-1.13.0",
        answers,
        usage: { input_tokens: 0, output_tokens: 0 },
      }),
      { status: 200 },
    );
  }) as typeof globalThis.fetch;
  return {
    client: createClassifierClient({
      selection: apiKeySelection("scripted"),
      fetch,
      egressAvailable: true,
      configuration,
    }),
    errors,
  };
}
