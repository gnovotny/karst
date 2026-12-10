// The three arms of the A/B (plan §3, D2) over one case's captured facts. Arm A asks today's
// questions through the real `rounds.ts` builders and reader; arms B and B2 are the slot designs.
// Each asks through a `ClassifierClient`, so a scripted, dry-run or live client runs the same code.
// Rule variant A' is no arm of its own: it reads arm A's answers with one more rule.
import {
  CLASSIFIER_CONFIGURATION,
  estimateClassifierTokens,
  packClassifierRequests,
  type ClassifierAnswer,
  type ClassifierChoiceAnswer,
  type ClassifierChoiceQuestion,
  type ClassifierClient,
  type ClassifierConfiguration,
  type ClassifierPackRefusal,
  type ClassifierQuestion,
  type ClassifierUsage,
} from "@karst/classifier/client";
import {
  ELEMENT_EDIT_CAPABILITIES,
  NO_ELEMENT_CHANGE,
  catalogVariants,
  editCapabilityNamesVariant,
  editVariantPicked,
  elementEditPicks,
  type EditNamedVariant,
  type ElementChange,
  type ElementEditAsk,
  type ElementEditCapability,
  type ElementEditPlan,
} from "@karst/classifier/element-edits";
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../../src/session-catalog-values.js";
import {
  CLASSIFIER_TIE_RULE,
  decide,
  decideNoul,
  EDIT_COUNT_MORE,
  EDIT_COUNTS,
  EDIT_NONE,
  EDIT_ONE_TARGET,
  EDIT_TARGET_ID,
  EDIT_TARGET_PAGE_ID,
  editCandidateQuestion,
  editCapabilityQuestion,
  editCapabilityTieIsNo,
  editCountQuestion,
  EDIT_FOCUS_HOLDER_CONFIDENT,
  EDIT_FOCUS_NONE,
  EDIT_FOCUS_PURPOSE,
  editFocusGroups,
  editFocusQuestion,
  editFocusShortName,
  editQuestionTarget,
  QuestionBook,
  readEditFocus,
  readEditTargets,
  withinMargin,
  type ClassifierEditDecisions,
  type Decision,
  type EditCandidateAnswer,
  type EditFocusCandidate,
  type EditFocusGroup,
  type EditQuestionTarget,
  type EditTargetsReading,
} from "@karst/classifier/rounds";
import { buildClassifierSpanPool, classifierLowerWords } from "@karst/classifier/spans";
import { classifierWordRivals } from "@karst/classifier/word-rivals";
import { classifierCellNames } from "@karst/classifier/cell-names";
import { ELEMENT_PURPOSE, VALUE_MEMBER } from "./capture.js";
import {
  slotsRequestHash,
  type SlotsAction,
  type SlotsCandidate,
  type SlotsCaseFacts,
  type SlotsElementFacts,
  type SlotsFixtureFacts,
  type SlotsSingleTier,
} from "./facts.js";
import { slotsPair, type SlotsPair } from "./labels.js";

/**
 * A, B, B2: the action-slots arms. F, W, FW: arm A with the focused conflict round (F), the
 * sharper candidate question (W), or both (its archived design note, `classifier-focused-conflict-round`).
 * Arm A and its variants ask the controller's setting follow-up when their element facts are
 * given (`elements`).
 */
export type SlotsArm = "A" | "B" | "B2" | "F" | "W" | "FW";
/** The arms a run takes when none is named. */
export const SLOTS_ARMS: readonly SlotsArm[] = ["A", "B", "B2"];
export const SLOTS_KNOWN_ARMS: readonly SlotsArm[] = ["A", "B", "B2", "F", "W", "FW"];
/**
 * What is scored: the arms; rule variant A' over arm A's answers; and F0 and FW0, arms F's and
 * FW's answers read without the focused round (paired A and W).
 */
export type SlotsScoredArm = SlotsArm | "A'" | "F0" | "FW0";
/** Arm A and its variants: they save in candidate order. */
export const slotsArmAFamily = (arm: SlotsScoredArm): boolean => arm !== "B" && arm !== "B2";

/** How an arm-A-family arm asks and reads (`ARM_OPTIONS`). */
export interface SlotsArmOptions {
  /** The focused conflict round before the user's targets form. */
  readonly focus: boolean;
  /** The sharper candidate question. */
  readonly sharp: boolean;
}
const ARM_OPTIONS: Readonly<Record<Exclude<SlotsArm, "B" | "B2">, SlotsArmOptions>> = {
  A: { focus: false, sharp: false },
  F: { focus: true, sharp: false },
  W: { focus: false, sharp: true },
  FW: { focus: true, sharp: true },
};

/** D5: four actions and an overflow slot. */
export const SLOTS_COUNT = 5;
export const SLOT_KEEP = "keep";
const CANDIDATE_PURPOSE = "classifier-edit-candidates";
const ROUND_PURPOSE = "classifier-edit-round";

/** One call an arm made. */
export interface SlotsCall {
  readonly purpose: string;
  readonly ids: readonly string[];
  readonly estimatedTokens: number;
  readonly latencyMs: number;
  readonly answers?: Readonly<Record<string, ClassifierAnswer>>;
  readonly usage?: ClassifierUsage;
  readonly error?: string;
  /** `slotsRequestHash` of the request as sent; a replay matches recorded answers by it. */
  readonly sha256?: string;
}

/**
 * A setting question an arm asked about one target, and whether its answer was dropped: the first
 * question, then one per setting picked (`elementEditPicks`), in the order asked.
 */
export interface SlotsSettingAnswer {
  readonly key: string;
  /** The target's other changes answered yes. */
  readonly beside: readonly SlotsAction[];
  /** The picked option's label (`variant "outline"`, `none of these`), or the tied ones. */
  readonly picked: string | { readonly tie: readonly string[] };
  /** The setting plan called the pick `redundant` beside the target's other changes. */
  readonly dropped: boolean;
  /** A pick the user confirms (`confirm`): asked between it and nothing else. */
  readonly confirm?: true;
}

/** What an arm read from its answers. */
export type SlotsReading =
  /** Saved without asking: the targets in the arm's order and their (candidate, action) pairs. */
  | {
      readonly kind: "save";
      readonly targets: readonly string[];
      readonly pairs: readonly SlotsPair[];
      /** A' only: its targets' capability rounds were never asked (arm A asked the user), so its pairs are not known. */
      readonly pairsUnknown?: true;
    }
  /**
   * The user is asked: a tie (of `edit-several`, a target question or a capability), a `targets`
   * form, or a look-alike form.
   */
  | { readonly kind: "ask"; readonly why: string; readonly offered: readonly string[] }
  /**
   * The request leaves the classifier: more than the arm takes, none of the candidates, an action
   * the target's planner refuses (`unsupported`, modelled from the facts' allowed actions), a form
   * that cannot be listed (`unaskable`), or a project-wide target question that fits no request
   * (`refused`, the controller's over-budget refusal).
   */
  | {
      readonly kind: "leave";
      readonly why: "too-many" | "none" | "unsupported" | "unaskable" | "refused";
    }
  /** A call failed or an answer was missing: a harness or transport fault, not a reading. */
  | { readonly kind: "fault"; readonly message: string };

export interface SlotsArmRun {
  readonly arm: SlotsScoredArm;
  readonly reading: SlotsReading;
  readonly calls: readonly SlotsCall[];
  /** Arm A: its `edit-several` answer, reported on controls (§5). */
  readonly several?: "yes" | "no" | "tie";
  /** Arm A: the path its reading took (several targets' candidate round, or the single path). */
  readonly path?: "several" | "single";
  /** Arm A: the targets its candidate round chose, before their capability rounds. */
  readonly readTargets?: readonly string[];
  /** Arm A: rule variant A' over the same answers. */
  readonly variant?: SlotsReading;
  /** Arms B and B2: the candidates their slot options offer, after the shortlist. */
  readonly offered?: readonly string[];
  /**
   * Arms F and FW: what the focused round did where the reading would ask the user's targets
   * form (`settled`: it chose the targets; `unsettled`: the form stands; `unfit`: its questions
   * fit no single request, so it was not asked), and `base`, the reading without it.
   */
  readonly focus?: {
    readonly outcome: "settled" | "unsettled" | "unfit";
    readonly base: SlotsReading;
  };
  /** Arm A and its variants: every setting question asked. */
  readonly settings?: readonly SlotsSettingAnswer[];
}

class SlotsFault extends Error {}

/** A stop the caller raised from inside `ask`, such as a budget cap; it ends the run, not the case. */
export class SlotsStop extends Error {}

/** The client's calls, recorded, and each answer checked present. */
class Asker {
  readonly calls: SlotsCall[] = [];
  constructor(
    private readonly client: ClassifierClient,
    private readonly signal: AbortSignal,
  ) {}
  get configuration(): ClassifierConfiguration {
    return this.client.configuration;
  }
  /** Asks `questions` in as many requests as packing takes, the round-1 overview dropped where it costs a request. */
  async ask(
    purpose: string,
    state: unknown,
    questions: readonly (readonly [string, ClassifierQuestion])[],
  ): Promise<Map<string, ClassifierAnswer>> {
    const packed = packWith(this.configuration, state, questions);
    if ("unfit" in packed) throw new SlotsFault(`${purpose}: unfit ${JSON.stringify(packed)}`);
    const byId = new Map(questions);
    const answers = new Map<string, ClassifierAnswer>();
    for (const [index, ids] of packed.chunks.entries()) {
      const named = packed.chunks.length === 1 ? purpose : `${purpose}-${index + 1}`;
      const body = Object.fromEntries(ids.map((id) => [id, byId.get(id)!]));
      const estimatedTokens = estimateClassifierTokens(
        JSON.stringify({ state: packed.state, questions: body }),
      );
      const sha256 = slotsRequestHash({ purpose: named, state: packed.state, questions: body });
      const started = performance.now();
      const result = await this.client.ask({
        purpose: named,
        state: packed.state,
        questions: body,
        signal: this.signal,
      });
      const latencyMs = Math.round(performance.now() - started);
      if (!result.ok) {
        this.calls.push({
          purpose: named,
          ids,
          estimatedTokens,
          latencyMs,
          ...(result.usage === undefined ? {} : { usage: result.usage }),
          error: result.message,
          sha256,
        });
        throw new SlotsFault(`${named}: ${result.message}`);
      }
      this.calls.push({
        purpose: named,
        ids,
        estimatedTokens,
        latencyMs,
        answers: result.answers,
        usage: result.usage,
        sha256,
      });
      for (const id of ids) {
        const answer = result.answers[id];
        if (answer === undefined) throw new SlotsFault(`${named}: no answer for ${id}`);
        answers.set(id, answer);
      }
    }
    return answers;
  }
}

function withoutOverview(state: unknown): unknown {
  if (typeof state !== "object" || state === null || !("application" in state)) return state;
  const { application: _application, ...rest } = state as Record<string, unknown>;
  return rest;
}

/** The controller's `packWith`: the overview rides only where it costs no request. */
export function packWith(
  config: ClassifierConfiguration,
  state: unknown,
  questions: readonly (readonly [string, ClassifierQuestion])[],
): { readonly chunks: readonly string[][]; readonly state: unknown } | ClassifierPackRefusal {
  const packed = packClassifierRequests(config, state, questions);
  const bare = withoutOverview(state);
  if (bare === state) return "chunks" in packed ? { chunks: packed.chunks, state } : packed;
  const without = packClassifierRequests(config, bare, questions);
  if (!("chunks" in without)) return "chunks" in packed ? { chunks: packed.chunks, state } : packed;
  return "chunks" in packed && packed.chunks.length <= without.chunks.length
    ? { chunks: packed.chunks, state }
    : { chunks: without.chunks, state: bare };
}

const questionsOf = (book: QuestionBook, ids: readonly string[]) =>
  ids.map((id) => [id, book.entries.get(id)!.question] as const);

/**
 * Design W's candidate question: yes means the request changes this thing itself, not a part
 * written inside it, a thing it is written inside, or a different thing with a similar name. A
 * collection keeps its own question. Otherwise as `editCandidateQuestion`.
 */
export const SHARP_CANDIDATE_INSTRUCTIONS =
  "Does the latest request change this existing thing itself? " +
  "Removing, moving or hiding an element changes it, and so does changing a value of it. " +
  "Answer no when the request changes only a part written inside this thing (its source below includes them), " +
  "only a thing this one is written inside, or a different thing with a similar name.";

function sharpCandidateQuestion(
  book: QuestionBook,
  candidate: Parameters<typeof editCandidateQuestion>[1],
): string {
  return book.addAs(`edit-candidate-${candidate.key}`, "edit", candidate.label, {
    type: "noul",
    instructions:
      candidate.asks ?? `${SHARP_CANDIDATE_INSTRUCTIONS}\nThe thing: ${candidate.description}`,
  });
}

/** Arm A's candidate round as the controller builds it, for replay and for the arm; `sharp` is design W's. */
export function armACandidateRound(
  fixture: SlotsFixtureFacts,
  sharp = false,
): {
  readonly book: QuestionBook;
  readonly ids: readonly string[];
  readonly countId: string;
} {
  const book = new QuestionBook();
  const ids = fixture.candidates.map((candidate) =>
    sharp ? sharpCandidateQuestion(book, candidate) : editCandidateQuestion(book, candidate),
  );
  const countId = editCountQuestion(book);
  return { book, ids: [...ids, countId], countId };
}

/** The candidate round's requests as arm A packs them: purpose, state and questions. */
export function armACandidateRequests(
  fixture: SlotsFixtureFacts,
  item: SlotsCaseFacts,
  configuration: ClassifierConfiguration = CLASSIFIER_CONFIGURATION,
) {
  const { book, ids } = armACandidateRound(fixture);
  const packed = packWith(configuration, item.state, questionsOf(book, ids));
  if ("unfit" in packed) throw new Error(`unfit ${JSON.stringify(packed)}`);
  return packed.chunks.map((chunk, index) => ({
    purpose: packed.chunks.length === 1 ? CANDIDATE_PURPOSE : `${CANDIDATE_PURPOSE}-${index + 1}`,
    state: packed.state,
    questions: Object.fromEntries(chunk.map((id) => [id, book.entries.get(id)!.question])),
  }));
}

/** One capability of a round as arm A builds it: its membership, its argument questions and their read. */
interface CapabilityRow {
  readonly capability: SlotsAction;
  readonly definition: ElementEditCapability;
  readonly member: string;
  readonly ids: readonly string[];
  readonly asked: ReturnType<ElementEditCapability["ask"]>;
  readonly read: ReturnType<ElementEditCapability["ask"]>["read"];
}

/** Every capability's membership and arguments about `about`, through the real builders. */
function capabilityRows(
  book: QuestionBook,
  about: EditQuestionTarget,
  request: string,
): readonly CapabilityRow[] {
  const spans = buildClassifierSpanPool(request);
  return ELEMENT_EDIT_CAPABILITIES.map((capability) => {
    const member = editCapabilityQuestion(book, capability, about);
    const asked = capability.ask(book, spans, about);
    return {
      capability: capability.id as SlotsAction,
      definition: capability,
      member,
      ids: asked.ids,
      asked,
      read: asked.read,
    };
  });
}

/** The capability round of `candidate` as arm A builds it: membership and arguments of every capability. */
export function armACapabilityRound(
  book: QuestionBook,
  candidate: SlotsCandidate,
  request: string,
): readonly CapabilityRow[] {
  return capabilityTarget(book, candidate, request).rows;
}

/** The capability round of `candidate` with the target its questions are about. */
function capabilityTarget(
  book: QuestionBook,
  candidate: SlotsCandidate,
  request: string,
): { readonly about: EditQuestionTarget; readonly rows: readonly CapabilityRow[] } {
  const about = editQuestionTarget(book, candidate);
  return { about, rows: capabilityRows(book, about, request) };
}

/** A target's change after its setting follow-up, as the controller's `planElement` reads it. */
type TargetChange =
  | { readonly kind: "leave" }
  | { readonly kind: "ask" }
  | { readonly kind: "pairs"; readonly pairs: readonly SlotsPair[] };

/**
 * The follow-up of one element target whose included changes (`included`, settled) hold a
 * setting, as the controller's `planElement` asks and reads it: every included change planned on
 * the element's facts (an unsupported plan ends the request), the follow-up questions those plans
 * leave open in one request (`classifier-edit-element`, the element's source as `element`), then
 * each plan in order with the questions its picks lead to (`elementEditPicks`), each in its own
 * request: a tied follow-up is the user's, a pick the plan calls `redundant` beside the other
 * included changes is dropped, an unsupported answer or a change that cannot build on the earlier
 * ones ends the request. Before them, a change the preflight left out for the variant its answers
 * name (`asVariant`) is restored when no setting picked sets that variant: the restored reading
 * (`otherwise`) is the outcome.
 */
async function settingFollowUp(
  asker: Asker,
  book: QuestionBook,
  key: string,
  rows: readonly CapabilityRow[],
  included: readonly SlotsAction[],
  answers: ReadonlyMap<string, ClassifierAnswer>,
  element: SlotsElementFacts | undefined,
  editState: unknown,
  asVariant?: SlotsAsVariant,
): Promise<{ readonly change: TargetChange; readonly answers: readonly SlotsSettingAnswer[] }> {
  if (element === undefined) throw new SlotsFault(`${key}: no element facts for its setting`);
  const decisions = decisionsOf(answers);
  const plans: { readonly capability: SlotsAction; readonly plan: ElementEditPlan }[] = [];
  for (const capability of included) {
    const row = rows.find((entry) => entry.capability === capability)!;
    const read = row.read(decisions);
    if (read.kind !== "settled") throw new SlotsFault(`${row.member}: its arguments not settled`);
    plans.push({ capability, plan: read.plan(element.facts, STATIC_SESSION_CATALOG_VALUES_V1) });
  }
  const leave = { kind: "leave" } as const;
  if (plans.some((row) => row.plan.kind === "unsupported")) return { change: leave, answers: [] };
  const follow = plans.flatMap((row) => (row.plan.kind === "ask" ? [row.plan] : []));
  for (const planned of follow)
    book.addAs(planned.id, "edit", planned.label, planned.question, planned.labels);
  const state = { ...(editState as Record<string, unknown>), element: element.excerpt };
  const asked = new Map<string, ClassifierAnswer>(
    follow.length === 0
      ? []
      : await asker.ask(
          ELEMENT_PURPOSE,
          state,
          questionsOf(
            book,
            follow.map((planned) => planned.id),
          ),
        ),
  );
  /** A follow-up's picks, each question its picks lead to asked in its own request; or its tie. */
  const settle = async (first: ElementEditAsk, others: ReadonlySet<string>) => {
    for (;;) {
      const read = elementEditPicks(
        first,
        (plan) => (asked.has(plan.id) ? choiceDecision(asked, plan.id) : undefined),
        others,
      );
      if (!("unasked" in read)) return read;
      const { id, label, question, labels } = read.unasked;
      book.addAs(id, "edit", label, question, labels);
      for (const [answered, answer] of await asker.ask(
        ELEMENT_PURPOSE,
        state,
        questionsOf(book, [id]),
      ))
        asked.set(answered, answer);
    }
  };
  const logged: SlotsSettingAnswer[] = [];
  const beside = included.filter((other) => other !== "prop");
  /** Logs a setting question's pick, or its tie (`confirm`: a pick the user confirms). */
  const log = (
    plan: ElementEditAsk,
    picked: string | readonly string[],
    dropped: boolean,
    confirm = false,
  ) =>
    logged.push({
      key,
      beside,
      picked:
        typeof picked === "string"
          ? (plan.labels[picked] ?? picked)
          : { tie: picked.map((option) => plan.labels[option] ?? option) },
      dropped,
      ...(confirm ? { confirm: true as const } : {}),
    });
  /** The ids of the target's included changes but `capability`. */
  const othersOf = (capability: SlotsAction): ReadonlySet<string> =>
    new Set<string>(included.filter((other) => other !== capability));
  const fold = async (): Promise<TargetChange> => {
    const setting = plans.find((row) => row.capability === "prop")?.plan;
    if (asVariant !== undefined && setting?.kind === "ask") {
      const read = await settle(setting, othersOf("prop"));
      if ("tie" in read) return { kind: "ask" };
      const named = asVariant.named;
      if (
        !read.picks.some(({ plan, key: pick }) => editVariantPicked(named, plan.setting?.(pick)))
      ) {
        for (const { plan, key: pick, tie } of read.picks) log(plan, tie ?? pick, false);
        const restored = asVariant.otherwise();
        if (restored.kind === "settled")
          throw new SlotsFault(`${key}: a restored change settled without its follow-up`);
        return restored.kind === "leave" ? leave : { kind: "ask" };
      }
    }
    let change: ElementChange = NO_ELEMENT_CHANGE;
    const kept: SlotsAction[] = [];
    for (const { capability, plan } of plans) {
      const parts: Exclude<ElementEditPlan, { readonly kind: "ask" }>[] = [];
      if (plan.kind !== "ask") parts.push(plan);
      else {
        const others = othersOf(capability);
        const read = await settle(plan, others);
        if ("tie" in read) {
          if (capability === "prop") {
            for (const { plan: asking, key: pick, tie } of read.picks)
              log(asking, tie ?? pick, asking.redundant?.(pick, others) === true);
            log(read.tie, read.keys, false, read.confirm === true);
          }
          return { kind: "ask" };
        }
        for (const { plan: asking, key: pick, tie } of read.picks) {
          const dropped = asking.redundant?.(pick, others) === true;
          if (capability === "prop") log(asking, tie ?? pick, dropped);
          if (!dropped) parts.push(asking.answer(pick));
        }
        if (parts.length === 0) continue;
      }
      for (const settled of parts) {
        if (settled.kind === "unsupported") return leave;
        if (settled.kind === "ready") {
          const next = settled.apply(change);
          if ("kind" in next) return leave;
          change = next;
        }
      }
      kept.push(capability);
    }
    return { kind: "pairs", pairs: kept.map((capability) => slotsPair(key, capability)) };
  };
  const change = await fold();
  return { change, answers: logged };
}

/** The answers' decisions, as the controller's `preflight` gives a capability's argument read. */
const decisionsOf = (answers: ReadonlyMap<string, ClassifierAnswer>): ClassifierEditDecisions => ({
  choice: (id) => {
    const answer = answers.get(id);
    return answer?.type === "choice" ? decide(answer, CLASSIFIER_TIE_RULE) : undefined;
  },
  noul: (id) => {
    const answer = answers.get(id);
    return answer?.type === "noul" ? decideNoul(answer.noul, CLASSIFIER_TIE_RULE) : undefined;
  },
});

/** `element-edits.ts`: the structural capabilities, each an element's whole change. */
const STRUCTURAL: ReadonlySet<SlotsAction> = new Set(["remove", "move"]);

/**
 * One element target's capability answers as the controller's `preflight` reads them
 * (`controller.ts` 5253-5384). Memberships first: a tie is the user's unless
 * `editCapabilityTieIsNo` reads it as no, `component` the catalog component the target renders
 * as; one that names a variant beside a setting yes reads as no (`editCapabilityNamesVariant`).
 * No change included leaves (`no-construction`, 5333); a structural change beside
 * another leaves (5339-5355); then each included change's arguments in capability order: a tie is
 * the user's, no stated value leaves (`missing-value`, 5366-5373). `past` is the several path's
 * (6931): it reads on past a tie, so a later leave still ends the request, and its ask carries the
 * changes already settled (`included`), which `planElement` checks against the element before
 * asking (5981-5990); the single path (8392) stops at the first tie. A leave here ends the whole
 * request: `planElement` hands it off (`beyondClassifier`, 5980).
 */
function preflightReading(
  rows: readonly CapabilityRow[],
  answers: ReadonlyMap<string, ClassifierAnswer>,
  past: boolean,
  /** The catalog component the target renders as. */
  component: string | undefined,
  keepVariant = false,
): PreflightReading {
  const decisions = decisionsOf(answers);
  const decided = rows.map((row) => ({ row, decision: noulDecision(answers, row.member) }));
  const yes = new Set<string>(
    decided.flatMap((entry) => (entry.decision === "yes" ? [entry.row.capability] : [])),
  );
  const variants = catalogVariants(component);
  let open = false;
  let named: EditNamedVariant | undefined;
  const included: CapabilityRow[] = [];
  for (const { row, decision } of decided) {
    const names =
      decision === "no" || keepVariant
        ? undefined
        : editCapabilityNamesVariant(row.asked, decisions, yes, variants);
    if (names !== undefined) {
      named = names;
      continue;
    }
    if (
      decision === "tie" &&
      !editCapabilityTieIsNo(
        row.definition,
        yes,
        () => component !== undefined,
        () => row.read(decisions),
      )
    ) {
      if (!past) return { kind: "ask", included: [] };
      open = true;
    }
    if (decision === "yes") included.push(row);
  }
  if (included.length === 0)
    return open ? { kind: "ask", included: [] } : { kind: "leave", why: "none" };
  if (included.length > 1 && included.some((row) => STRUCTURAL.has(row.capability)))
    return { kind: "leave", why: "unsupported" };
  const settled: SlotsAction[] = [];
  for (const row of included) {
    const kind = row.read(decisions).kind;
    if (kind === "tie") {
      if (!past) return { kind: "ask", included: [] };
      open = true;
    } else if (kind === "missing") return { kind: "leave", why: "unsupported" };
    else if (kind === "unanswered") throw new SlotsFault(`${row.member}: an argument unanswered`);
    else settled.push(row.capability);
  }
  if (open) return { kind: "ask", included: settled };
  return named === undefined
    ? { kind: "settled", included: settled }
    : {
        kind: "settled",
        included: settled,
        asVariant: {
          named,
          otherwise: () => preflightReading(rows, answers, past, component, true),
        },
      };
}

/** `preflightReading`'s result. */
type PreflightReading =
  | { readonly kind: "ask"; readonly included: readonly SlotsAction[] }
  | { readonly kind: "leave"; readonly why: "none" | "unsupported" }
  | {
      readonly kind: "settled";
      readonly included: readonly SlotsAction[];
      readonly asVariant?: SlotsAsVariant;
    };

/** A change the preflight left out for the variant its answers name, and the reading that restores it. */
interface SlotsAsVariant {
  readonly named: EditNamedVariant;
  otherwise(): PreflightReading;
}

/** The catalog component an element renders as (the controller's `rendersAs`). */
const catalogOf = (fixture: SlotsFixtureFacts, key: string): string | undefined =>
  fixture.elements[key]?.catalog;

/** The state of the per-target rounds: the candidate round's, with the listed changes. */
export const editStateOf = (fixture: SlotsFixtureFacts, item: SlotsCaseFacts): unknown => ({
  ...(item.state as Record<string, unknown>),
  changes: fixture.changes,
});

/** The controller's `spelledOut`: whether the request's words hold `name`'s words in their order. */
function spells(request: string, name: string | undefined): boolean {
  if (name === undefined) return false;
  const words = classifierLowerWords(request);
  const wanted = classifierLowerWords(name);
  return (
    wanted.length > 0 &&
    words.some((_, at) => wanted.every((word, index) => words[at + index] === word))
  );
}

/**
 * The record of an arm's setting questions: the element facts its follow-ups plan on, and the
 * answers.
 */
interface SettingLog {
  readonly elements: Readonly<Record<string, SlotsElementFacts>>;
  readonly answers: SlotsSettingAnswer[];
}

type Rounds = {
  readonly asker: Asker;
  readonly fixture: SlotsFixtureFacts;
  readonly item: SlotsCaseFacts;
  readonly book: QuestionBook;
  /** Arm A and its variants. */
  readonly settings?: SettingLog;
};

/**
 * The chosen targets' capability rounds (arms A and B2): an element's one request of membership
 * and arguments, read as `preflightReading` with `past`; a collection's action is adding fields,
 * an instance's a slot. A leave of any target ends the request; else a tie of any asks the user.
 * With `settings`, a target whose settled changes include a setting is then planned and its
 * follow-up request asked (`settingFollowUp`) before the next target's round, as the controller
 * does.
 */
async function capabilityRounds(rounds: Rounds, targets: readonly string[]): Promise<SlotsReading> {
  const { asker, fixture, item, book, settings } = rounds;
  const byKey = new Map(fixture.candidates.map((candidate) => [candidate.key, candidate]));
  const editState = editStateOf(fixture, item);
  const pairs: SlotsPair[] = [];
  const tied: string[] = [];
  const refusedPair = (pair: SlotsPair): boolean => {
    const at = pair.lastIndexOf(":");
    return !byKey.get(pair.slice(0, at))!.actions.includes(pair.slice(at + 1) as SlotsAction);
  };
  for (const key of targets) {
    const candidate = byKey.get(key)!;
    if (candidate.kind === "collection") {
      pairs.push(slotsPair(key, "fields"));
      continue;
    }
    if (candidate.kind === "instance") {
      pairs.push(slotsPair(key, "slot"));
      continue;
    }
    const { rows: round } = capabilityTarget(book, candidate, item.request);
    const answers = await asker.ask(
      ROUND_PURPOSE,
      editState,
      questionsOf(
        book,
        round.flatMap((row) => [row.member, ...row.ids]),
      ),
    );
    const read = preflightReading(round, answers, true, catalogOf(fixture, key));
    if (read.kind === "leave") return { kind: "leave", why: read.why };
    const own = read.included.map((capability) => slotsPair(key, capability));
    if (
      settings === undefined ||
      read.kind !== "settled" ||
      !read.included.includes("prop") ||
      own.some(refusedPair)
    ) {
      if (read.kind === "ask") tied.push(key);
      pairs.push(...own);
      continue;
    }
    // The controller plans this target and asks its follow-up before the next target's round.
    const follow = await settingFollowUp(
      asker,
      book,
      key,
      round,
      read.included,
      answers,
      settings.elements[key],
      editState,
      read.asVariant,
    );
    settings.answers.push(...follow.answers);
    if (follow.change.kind === "leave") return { kind: "leave", why: "unsupported" };
    if (follow.change.kind === "ask") tied.push(key);
    else pairs.push(...follow.change.pairs);
  }
  // The planner refuses an action the element's facts do not allow, before anything is saved or
  // asked: a target's settled changes are checked before its question (`planElement`).
  return pairs.some(refusedPair)
    ? { kind: "leave", why: "unsupported" }
    : tied.length > 0
      ? { kind: "ask", why: "capability tie", offered: [...new Set(tied)] }
      : { kind: "save", targets, pairs };
}

/** `controller.ts` `PENDING_MAX_OPTIONS`: a form lists at most this many things. */
const FORM_MAX_OPTIONS = 64;

/** A Choice answer decided by the tie rule; a missing one is a fault. */
function choiceDecision(answers: ReadonlyMap<string, ClassifierAnswer>, id: string): Decision {
  const answer = answers.get(id);
  if (answer?.type !== "choice") throw new SlotsFault(`${id}: not a Choice answer`);
  return decide(answer, CLASSIFIER_TIE_RULE);
}

/** A Noul answer decided by the tie rule; a missing one is a fault. */
function noulDecision(answers: ReadonlyMap<string, ClassifierAnswer>, id: string) {
  const answer = answers.get(id);
  if (answer?.type !== "noul") throw new SlotsFault(`${id}: not a Noul answer`);
  return decideNoul(answer.noul, CLASSIFIER_TIE_RULE);
}

/**
 * The controller's `valueLeft`: when the project has values, a path that changes no value ends
 * when the request also changes one (a tie asks the user). Undefined when it goes on.
 */
function valueLeft(
  fixture: SlotsFixtureFacts,
  answers: ReadonlyMap<string, ClassifierAnswer>,
): SlotsReading | undefined {
  if (fixture.value === undefined) return undefined;
  const decision = noulDecision(answers, VALUE_MEMBER);
  if (decision === "tie") return { kind: "ask", why: "value tie", offered: [] };
  return decision === "yes" ? { kind: "leave", why: "unsupported" } : undefined;
}

/**
 * Row 5 (`controller.ts` `countedOneForm`, 4677-4688 and 5136-5146): a count of one whose
 * candidate answers asked the form takes the single path, and every form it asks lists the
 * innermost yes answers its options do not account for.
 */
interface RowFive {
  /** The form the candidate answers asked: the yes and unsure answers. */
  readonly offered: readonly string[];
  /** The yes answers that hold no other yes answer. */
  readonly innermost: readonly string[];
  /** The tied answers. */
  readonly tied: readonly string[];
}

/**
 * What the single path's form rules read of the request and the elements (`controller.ts`:
 * `spelled`, `namesOf`, `matches`, `alikeOf`, `singledOut`, `byWords`, `askTargets`,
 * `askLookAlikes`, `askTie`, `unsureNone`, `accounts`), over the fixture's element table.
 * Mirrored: they are closures of the controller's turn.
 */
function singleForms(fixture: SlotsFixtureFacts, request: string, rowFive?: RowFive) {
  const elements = fixture.elements;
  const candidateOf = new Map(fixture.candidates.map((candidate) => [candidate.key, candidate]));
  const words = classifierLowerWords(request);
  const spelled = (text: string): readonly (readonly [number, number])[] => {
    const wanted = classifierLowerWords(text);
    return wanted.length === 0
      ? []
      : words.flatMap((_, at) =>
          wanted.every((word, index) => words[at + index] === word)
            ? [[at, at + wanted.length] as const]
            : [],
        );
  };
  const namesOf = (key: string): readonly string[] => {
    const row = elements[key];
    return row === undefined
      ? []
      : [
          ...(row.name === undefined ? [] : [row.name]),
          ...(row.component === undefined ? [] : [row.component]),
        ];
  };
  const matches = (key: string): boolean => namesOf(key).some((text) => spelled(text).length > 0);
  /**
   * What an element renders as (the controller's `rendersAs`): the catalog component its `as` or
   * tag names, keyed `karst/catalog#<export>`, else its tag as written.
   */
  const rendersAs = (key: string): string | undefined => {
    const row = elements[key];
    return row === undefined
      ? undefined
      : row.catalog === undefined
        ? row.tag
        : `karst/catalog#${row.catalog}`;
  };
  /** The other elements that render as the element does. */
  const alikeOf = (key: string, within?: ReadonlySet<string>): string[] =>
    Object.keys(elements).filter(
      (other) =>
        other !== key &&
        rendersAs(other) === rendersAs(key) &&
        (within === undefined || within.has(other)),
    );
  /** The request names the table cell that is the element or holds it by its row and column (`cellNamed`). */
  const cellNamed = classifierCellNames(
    () =>
      Object.entries(elements).map(([key, row]) => ({
        key,
        renders:
          row.catalog === undefined
            ? row.tag
            : STATIC_SESSION_CATALOG_VALUES_V1.componentRoots[row.catalog]?.rootTag,
        ...(row.name === undefined ? {} : { text: row.name }),
        within: row.within ?? [],
      })),
    (text) => spelled(text).length > 0,
  );
  /** The request's words name the element and none of its look-alikes, by its names or its table row and column. */
  const singledOut = (key: string, within?: ReadonlySet<string>): boolean => {
    const text = elements[key]?.name;
    const own = text === undefined ? [] : spelled(text);
    const namedBeside = (other: string): boolean =>
      namesOf(other)
        .flatMap(spelled)
        .some(
          ([start, end]) =>
            !own.some(([from, to]) => from <= start && end <= to && end - start < to - from),
        );
    const alike = alikeOf(key, within);
    if (matches(key) && !alike.some(namedBeside)) return true;
    return cellNamed(key) && !alike.some(cellNamed);
  };
  /**
   * Elements' keys in a form's order (`byWords`, 4752-4778): the request's words match first, then
   * the most of its words shared, then the heavier `weight`, then source order.
   */
  const byWords = (keys: readonly string[], weight: (key: string) => number = () => 0) => {
    const said = new Set(words);
    const shared = (key: string): number =>
      new Set(
        namesOf(key)
          .flatMap(classifierLowerWords)
          .filter((word) => said.has(word)),
      ).size;
    return keys
      .map((key) => ({
        key,
        match: matches(key),
        shared: shared(key),
        weight: weight(key),
        at: Number(key.slice(1)),
      }))
      .sort(
        (left, right) =>
          Number(right.match) - Number(left.match) ||
          right.shared - left.shared ||
          right.weight - left.weight ||
          left.at - right.at,
      )
      .map(({ key }) => key);
  };
  /**
   * Whether a pick accounts for candidate `key`'s yes answer (`accounts`, 8738-8754): `key` is
   * the pick, holds it, or counts with it (a collection and an instance that shows or declares
   * it). A value accounts for the elements that read it, which the facts do not record; the
   * single path refuses that case as a fault.
   */
  const accounts = (pick: string, key: string): boolean => {
    const holders = candidateOf.get(pick)?.within ?? elements[pick]?.within ?? [];
    const counts = (thing: string, collection: string): boolean =>
      candidateOf.get(collection)?.kind === "collection" &&
      candidateOf.get(thing)?.shows?.includes(collection) === true;
    return key === pick || holders.includes(key) || counts(key, pick) || counts(pick, key);
  };
  /** Row 5's innermost yes answers that no key of `keys` accounts for (`rowFiveMissing`, 8758-8762). */
  const missing = (keys: readonly string[]): readonly string[] =>
    rowFive?.innermost.filter((key) => !keys.some((listed) => accounts(listed, key))) ?? [];
  /** Row 5's tied answers that `pick` does not account for and that are not inside it (8956-8975). */
  const tiedMissing = (pick: string): readonly string[] =>
    rowFive?.tied.filter(
      (key) =>
        !accounts(pick, key) &&
        !(candidateOf.get(key)?.within ?? elements[key]?.within ?? []).includes(pick),
    ) ?? [];
  /**
   * The user's form (`askTargets`, 4683-4747): the listed things and, on row 5, the innermost
   * yes answers they do not account for. One that cannot be listed (too many, or two labels
   * alike) leaves.
   */
  const form = (why: string, listed: readonly string[]): SlotsReading => {
    const offered = [...listed, ...missing(listed)];
    if (offered.length > FORM_MAX_OPTIONS) return { kind: "leave", why: "unaskable" };
    // Elements beyond the candidate round have no label in the facts and are not compared.
    const labels = offered.flatMap((key) => candidateOf.get(key)?.label ?? []);
    if (new Set(labels).size !== labels.length) return { kind: "leave", why: "unaskable" };
    return { kind: "ask", why, offered };
  };
  /** The elements a request word names by their tag that the element does not account for (`classifierWordRivals`). */
  const wordRivals = (key: string, within?: ReadonlySet<string>): string[] => {
    const own = elements[key]!;
    const holders = own.within ?? [];
    return classifierWordRivals(
      request,
      {
        key,
        tag: own.tag,
        within: holders,
        text: own.name,
        catalog: own.catalog,
        component: own.component,
        holderTags: holders.flatMap((holder) => elements[holder]?.tag ?? []),
      },
      Object.entries(elements)
        .filter(([other]) => within === undefined || within.has(other))
        .map(([other, row]) => ({ key: other, tag: row.tag, within: row.within ?? [] })),
    );
  };
  /**
   * An element settled on whose look-alikes the request's words do not set apart, or that a
   * request word does not name beside an element it names (`wordRivals`): the form
   * (`askLookAlikes`), whose worst word matches give way to row 5's switches.
   */
  const lookAlikes = (key: string, within?: ReadonlySet<string>): SlotsReading | undefined => {
    if (elements[key] === undefined) return undefined;
    const rivals = wordRivals(key, within);
    const alike =
      alikeOf(key, within).length === 0 || singledOut(key, within) ? [] : alikeOf(key, within);
    if (alike.length === 0 && rivals.length === 0) return undefined;
    const listed = byWords([key, ...new Set([...alike, ...rivals])]);
    let rest = FORM_MAX_OPTIONS - missing([key]).length - 1;
    return form(
      "look-alike form",
      listed.length > FORM_MAX_OPTIONS
        ? listed
        : listed.filter((other) => other === key || rest-- > 0),
    );
  };
  /** A tied target question (`askTie`, 8610-8623): the tied things, or one tied element's look-alike form. */
  const tie = (decision: Decision, within?: ReadonlySet<string>): SlotsReading | undefined => {
    if ("pick" in decision) return undefined;
    const tied = decision.tie.filter((key) => key !== EDIT_NONE);
    if (tied.length === 0) return undefined;
    const only = tied.length === 1 && elements[tied[0]!] !== undefined ? tied[0] : undefined;
    return (only === undefined ? undefined : lookAlikes(only, within)) ?? form("target tie", tied);
  };
  /**
   * An unsure "none" on the project-wide question (`unsureNone`, 8638-8698): the elements of the
   * heaviest tag (the tag each renders as), the tied elements' tags, and every tag within the
   * margin while the form has room beside row 5's switches.
   */
  const unsureNone = (
    answer: ClassifierChoiceAnswer,
    tied: readonly string[],
  ): SlotsReading | undefined => {
    if ((answer.probabilities[EDIT_NONE] ?? 0) >= CLASSIFIER_TIE_RULE.confident) return undefined;
    const weight = new Map<string, number>();
    let likeliest: { readonly key: string; readonly probability: number } | undefined;
    for (const [key, probability] of Object.entries(answer.probabilities)) {
      const tag = rendersAs(key);
      if (tag === undefined || probability <= 0) continue;
      weight.set(tag, (weight.get(tag) ?? 0) + probability);
      if (likeliest === undefined || probability > likeliest.probability)
        likeliest = { key, probability };
    }
    if (likeliest === undefined) return undefined;
    if (tied.length > 0 ? tied.every((key) => singledOut(key)) : singledOut(likeliest.key))
      return tied.length > 0 ? undefined : form("unsure none", [likeliest.key]);
    const ranked = [...weight].sort((left, right) => right[1] - left[1]);
    const heaviest = ranked[0]![1];
    const must = new Set([ranked[0]![0], ...tied.flatMap((key) => rendersAs(key) ?? [])]);
    const members = (tag: string) => Object.keys(elements).filter((key) => rendersAs(key) === tag);
    const offered = [...must].flatMap(members);
    const room = FORM_MAX_OPTIONS - missing(offered).length;
    if (offered.length > room) return undefined;
    for (const [tag, summed] of ranked) {
      if (must.has(tag) || !withinMargin(heaviest - summed, CLASSIFIER_TIE_RULE)) continue;
      const more = members(tag);
      if (offered.length + more.length <= room) offered.push(...more);
    }
    const labels = offered.flatMap((key) => candidateOf.get(key)?.label ?? []);
    if (offered.length === 0 || new Set(labels).size !== labels.length) return undefined;
    return form(
      "unsure none",
      byWords(offered, (key) => weight.get(rendersAs(key)!) ?? 0),
    );
  };
  /** `keys` in the controller's candidate order (`candidateOf`), keys outside the round last. */
  const inCandidateOrder = (keys: readonly string[]): string[] => [
    ...fixture.candidates.flatMap((candidate) =>
      keys.includes(candidate.key) ? [candidate.key] : [],
    ),
    ...keys.filter((key) => !candidateOf.has(key)),
  ];
  return { lookAlikes, tie, unsureNone, form, missing, tiedMissing, inCandidateOrder };
}

/** The focused round is the controller's (`rounds.ts`): its purpose, its "none" and its holder bar. */
export const SLOTS_FOCUS_PURPOSE = EDIT_FOCUS_PURPOSE;
export const FOCUS_NONE = EDIT_FOCUS_NONE;
export const FOCUS_HOLDER_CONFIDENT = EDIT_FOCUS_HOLDER_CONFIDENT;

/** A fixture's candidates as the focused round names them (the controller's `focused`). */
function focusCandidates(fixture: SlotsFixtureFacts): Map<string, EditFocusCandidate> {
  return new Map(
    fixture.candidates.map((candidate) => [
      candidate.key,
      {
        key: candidate.key,
        kind: candidate.kind,
        thing: candidate.thing,
        short: editFocusShortName(candidate.kind, candidate.label, candidate.name),
        within: candidate.within,
        shows: candidate.shows ?? [],
      },
    ]),
  );
}

/** The focused round's questions over the things a targets form lists (`editFocusGroups`). */
export function focusGroups(
  fixture: SlotsFixtureFacts,
  listed: readonly string[],
): readonly EditFocusGroup[] | undefined {
  return editFocusGroups(focusCandidates(fixture), listed);
}

/** A focused question (`editFocusQuestion`). */
export function focusQuestion(
  fixture: SlotsFixtureFacts,
  group: EditFocusGroup,
): ClassifierChoiceQuestion {
  return editFocusQuestion(focusCandidates(fixture), group);
}

/**
 * The focused round over a form's listed things and a decided count, as the controller's
 * `focused` asks it: none when the form would not be asked or its questions do not fit one
 * request; otherwise one request, read by `readEditFocus`.
 */
async function focusRound(
  asker: Asker,
  fixture: SlotsFixtureFacts,
  state: unknown,
  listed: readonly string[],
  count: number,
): Promise<
  | { readonly outcome: "settled"; readonly targets: readonly string[] }
  | {
      readonly outcome: "unsettled" | "unfit";
    }
> {
  const byKey = focusCandidates(fixture);
  const labelOf = new Map(fixture.candidates.map((candidate) => [candidate.key, candidate.label]));
  const labels = listed.map((key) => labelOf.get(key));
  if (listed.length > FORM_MAX_OPTIONS || new Set(labels).size !== labels.length)
    return { outcome: "unfit" };
  const groups = editFocusGroups(byKey, listed);
  if (groups === undefined || groups.length === 0) return { outcome: "unfit" };
  const questions = groups.map((group) => [group.id, editFocusQuestion(byKey, group)] as const);
  const packed = packWith(asker.configuration, state, questions);
  if ("unfit" in packed || packed.chunks.length !== 1) return { outcome: "unfit" };
  const answers = await asker.ask(SLOTS_FOCUS_PURPOSE, state, questions);
  // The corpus has no page picks.
  const reading = readEditFocus(
    groups,
    answers,
    CLASSIFIER_TIE_RULE,
    count,
    byKey,
    fixture.candidates.map((candidate) => candidate.key),
  );
  return reading.kind === "settled"
    ? { outcome: "settled", targets: reading.targets }
    : { outcome: "unsettled" };
}

/** The page question's "none" (a page not listed), which a tied page answer also takes. */
const PAGE_NONE = "none";

/**
 * Arm A's single path (`controller.ts`, from "The edit round: the target, every capability's
 * membership and arguments" through the chosen target's path): the edit round as captured; the
 * page answer picks the tiers (a named page's own tier, else the scoped one, then the project-wide
 * question); each tier's "none" goes on, a tie is the user's (`askTie`), an unsure project-wide
 * "none" opens the form of look-alike tags (`unsureNone`); a chosen element the request's words do
 * not single out among its look-alikes in its tier is the look-alike form. A project-wide first
 * tier's pick stands but for a cut list's pick off the named page (8786-8817). On row 5
 * (`rowFive`) every form lists the innermost yes answers it does not account for, and a pick that
 * does not account for every one, or for a tied answer not inside it, asks the form of the
 * round's answers beside it (8956-8975). Then
 * the chosen target's change from the round's capability answers. The leftover check is not read,
 * as on the several path.
 */
async function singlePath(rounds: Omit<Rounds, "book">, rowFive?: RowFive): Promise<SlotsReading> {
  const { asker, fixture, item } = rounds;
  const single = item.single;
  // The first tier's question fits no request: the controller refuses before asking (over-budget).
  if (single.round.length === 0) return { kind: "leave", why: "refused" };
  const editState = editStateOf(fixture, item);
  const answers = await asker.ask(ROUND_PURPOSE, editState, single.round);
  let pageKey = PAGE_NONE;
  if (single.page !== undefined) {
    const page = choiceDecision(answers, single.page);
    if ("pick" in page && single.branches[page.pick] !== undefined) pageKey = page.pick;
  }
  const branch = single.branches[pageKey]!;
  const forms = singleForms(fixture, item.request, rowFive);
  const firstTier = single.round[0]![0];
  const candidateKeys = new Set(fixture.candidates.map((candidate) => candidate.key));
  /**
   * The keys a page tier holds (`tier.keys`): its question's options, and the candidate round's
   * when it is the scoped tier or asks what the scoped tier asks (the case's own page). The
   * project-wide question has none.
   */
  const keysOf = (tier: SlotsSingleTier): ReadonlySet<string> | undefined => {
    if (tier.id === EDIT_TARGET_ID) return undefined;
    const question = tier.asked?.question ?? single.round[0]![1];
    const options = question.type === "choice" ? Object.keys(question.criteria) : [];
    const asScoped =
      tier.asked === undefined || JSON.stringify(question) === JSON.stringify(single.round[0]![1]);
    return new Set([
      ...options,
      ...(asScoped && firstTier !== EDIT_TARGET_ID ? candidateKeys : []),
    ]);
  };
  let chosen: string | undefined;
  let within: ReadonlySet<string> | undefined;
  // A pick of the project-wide question asked first stands (`widePick`, 8752-8783), unless that
  // question was cut to one Choice (`unlisted`) and the pick is off the page the page answer
  // names: that page's tier is asked, and a different pick or a tie there is the user's form of
  // both. Its "none", the same pick, or no tier of the page keeps the pick. A page answer of "none"
  // or a tie names no page. Without a page question, or on the loaded page, the tiers run in order
  // with this question first, which picks the same.
  const first = single.round[0]![1];
  if (firstTier === EDIT_TARGET_ID && first.type === "choice") {
    const wide = choiceDecision(answers, EDIT_TARGET_ID);
    if ("pick" in wide && wide.pick !== EDIT_NONE) {
      const pick = wide.pick;
      const unlisted = Object.keys(fixture.elements).filter(
        (key) => !Object.hasOwn(first.criteria, key),
      ).length;
      // The page's keys as its tier question lists them; a page tier cut to one Choice holds more.
      const own =
        pageKey === PAGE_NONE
          ? undefined
          : branch.tiers.find(
              (tier) => tier.id === EDIT_TARGET_PAGE_ID && tier.asked !== undefined,
            );
      if (unlisted > 0 && own !== undefined && keysOf(own)?.has(pick) !== true) {
        const asked = await asker.ask(`classifier-${own.id}`, editState, [
          [own.id, own.asked!.question],
        ]);
        const decision = choiceDecision(asked, own.id);
        const other = ("pick" in decision ? [decision.pick] : decision.tie).filter(
          (key) => key !== pick && key !== EDIT_NONE,
        );
        if (other.length > 0)
          return forms.form("targets form", forms.inCandidateOrder([pick, ...other]));
      }
      chosen = pick;
    }
  }
  for (const tier of chosen === undefined ? branch.tiers : []) {
    const asked =
      tier.asked === undefined
        ? answers
        : await asker.ask(`classifier-${tier.id}`, editState, [[tier.id, tier.asked.question]]);
    const decision = choiceDecision(asked, tier.id);
    const keys = keysOf(tier);
    if (
      tier.id === EDIT_TARGET_ID &&
      ("pick" in decision
        ? decision.pick === EDIT_NONE
        : decision.tie.includes(EDIT_NONE) &&
          decision.tie.every((key) => key === EDIT_NONE || fixture.elements[key] !== undefined))
    ) {
      const unsure = forms.unsureNone(
        asked.get(tier.id) as ClassifierChoiceAnswer,
        "pick" in decision ? [] : decision.tie.filter((key) => key !== EDIT_NONE),
      );
      if (unsure !== undefined) return unsure;
    }
    const tied = forms.tie(decision, keys);
    if (tied !== undefined) return tied;
    if ("pick" in decision && decision.pick !== EDIT_NONE) {
      chosen = decision.pick;
      within = keys;
      break;
    }
  }
  if (chosen === undefined)
    return branch.end === "unfit"
      ? { kind: "leave", why: "refused" }
      : branch.end === "none"
        ? { kind: "leave", why: "none" }
        : { kind: "fault", message: "single path: the component question is not modelled" };
  const candidate = fixture.candidates.find((row) => row.key === chosen);
  if (fixture.elements[chosen] !== undefined) {
    const alike = forms.lookAlikes(chosen, within);
    if (alike !== undefined) return alike;
  }
  // Row 5: the pick stands when it accounts for every innermost yes answer and every tied answer
  // not inside it; else the user's form of the round's yes and unsure answers, beside the pick
  // (8956-8975).
  if (
    rowFive !== undefined &&
    (forms.missing([chosen]).length > 0 || forms.tiedMissing(chosen).length > 0)
  ) {
    if (candidate === undefined && fixture.elements[chosen] === undefined)
      return { kind: "fault", message: "row 5: a value's reads are not in the facts" };
    const pick = chosen;
    return forms.form(
      "targets form",
      forms.inCandidateOrder([
        ...new Set([pick, ...rowFive.offered.filter((key) => key !== pick)]),
      ]),
    );
  }
  if (candidate?.kind === "collection")
    return (
      valueLeft(fixture, answers) ?? {
        kind: "save",
        targets: [chosen],
        pairs: [slotsPair(chosen, "fields")],
      }
    );
  if (candidate?.kind === "instance")
    return (
      valueLeft(fixture, answers) ?? {
        kind: "save",
        targets: [chosen],
        pairs: [slotsPair(chosen, "slot")],
      }
    );
  // The single path's round: the real builders' ids under `EDIT_ONE_TARGET`.
  const roundBook = new QuestionBook();
  const round = capabilityRows(roundBook, EDIT_ONE_TARGET, item.request);
  const included = round.map((row) => ({ ...row, decision: noulDecision(answers, row.member) }));
  if (fixture.elements[chosen] === undefined) {
    // A value (`editValue`): it changes on its own, so an element change beside it ends the request.
    if (included.some((row) => row.decision === "tie"))
      return { kind: "ask", why: "capability tie", offered: [chosen] };
    if (included.some((row) => row.decision === "yes"))
      return { kind: "leave", why: "unsupported" };
    return { kind: "save", targets: [chosen], pairs: [] };
  }
  const left = valueLeft(fixture, answers);
  if (left !== undefined) return left;
  const read = preflightReading(round, answers, false, catalogOf(fixture, chosen));
  if (read.kind === "ask") return { kind: "ask", why: "capability tie", offered: [chosen] };
  if (read.kind === "leave") return { kind: "leave", why: read.why };
  const pairs = read.included.map((capability) => slotsPair(chosen, capability));
  // The planner refuses an action the element's facts do not allow (known for candidates only).
  if (
    candidate !== undefined &&
    pairs.some(
      (pair) => !candidate.actions.includes(pair.slice(pair.lastIndexOf(":") + 1) as SlotsAction),
    )
  )
    return { kind: "leave", why: "unsupported" };
  const settings = rounds.settings;
  if (settings === undefined || !read.included.includes("prop"))
    return { kind: "save", targets: [chosen], pairs };
  // The chosen element's follow-up request, read as the controller does.
  const follow = await settingFollowUp(
    asker,
    roundBook,
    chosen,
    round,
    read.included,
    answers,
    settings.elements[chosen],
    editState,
    read.asVariant,
  );
  settings.answers.push(...follow.answers);
  const { change } = follow;
  return change.kind === "leave"
    ? { kind: "leave", why: "unsupported" }
    : change.kind === "ask"
      ? { kind: "ask", why: "capability tie", offered: [chosen] }
      : { kind: "save", targets: [chosen], pairs: change.pairs };
}

/**
 * Rule variant A' (harness only): every candidate answered yes or unsure that encloses a yes
 * answer (is in its `within`) or counts with a yes collection (its `shows`) is dropped at any
 * count and answer probability, and today's reading follows. Today's reading drops a container
 * only on a count of two or three, only for a yes inside it answered at least as high, and only
 * to compare the count. So A' can save where arm A asks (a count of one, a container answered
 * higher), and where it asks, its form may leave out a container the request means.
 */
function withoutContainers(rows: readonly EditCandidateAnswer[]): EditCandidateAnswer[] {
  const yes = new Set(rows.flatMap((row) => (row.answer === "yes" ? [row.key] : [])));
  const holding = new Set(rows.flatMap((row) => (row.answer === "yes" ? row.within : [])));
  return rows.filter(
    (row) =>
      row.answer === "no" ||
      !(holding.has(row.key) || row.shows?.some((key) => yes.has(key)) === true),
  );
}

const sameTargets = (left: EditTargetsReading, right: EditTargetsReading): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

/**
 * Arm A, today's path: `edit-several` with the scope Nouls as captured. A tie asks the user; a no
 * takes the single path. A yes asks the candidate round; its reading (with the controller's
 * rereading of spelled-out names) leaves, asks the form, takes the single path on a count of one
 * that the answers do not settle (row 5), or chooses the targets: the value question before
 * several targets or a collection, then each target's capability round. A' reads the same
 * answers; where its targets differ from A's, A asked the user and no capability round was asked
 * for them, so A' saves its targets with its pairs unknown.
 *
 * Arms F, W and FW are arm A with the controller's focused round before the several path's
 * targets form on a count of two or three, design W's candidate question, or both. Rule variant A' is read for arm A only.
 */
async function armA(
  rounds: Omit<Rounds, "book">,
  arm: Exclude<SlotsArm, "B" | "B2"> = "A",
): Promise<Omit<SlotsArmRun, "calls">> {
  const { asker, fixture, item } = rounds;
  const options = ARM_OPTIONS[arm];
  const several = await asker.ask(
    "classifier-edit-several",
    item.state,
    Object.entries(item.several),
  );
  const severalDecision = noulDecision(several, "edit-several");
  const own = (reading: SlotsReading) => (arm === "A" ? { variant: reading } : {});
  if (severalDecision === "tie") {
    const reading: SlotsReading = { kind: "ask", why: "several tie", offered: [] };
    return { arm, several: severalDecision, reading, ...own(reading) };
  }
  if (severalDecision === "no") {
    const reading = await singlePath(rounds);
    return { arm, several: severalDecision, path: "single", reading, ...own(reading) };
  }
  let focus: SlotsArmRun["focus"];
  /** The focused round before `form`; the targets it settles on, or undefined when the form stands. */
  const focused = async (
    form: Extract<SlotsReading, { kind: "ask" }>,
    count: number,
  ): Promise<readonly string[] | undefined> => {
    const result = await focusRound(asker, fixture, item.state, form.offered, count);
    focus = { outcome: result.outcome, base: form };
    return result.outcome === "settled" ? result.targets : undefined;
  };
  const { book, ids, countId } = armACandidateRound(fixture, options.sharp);
  const answers = await asker.ask(CANDIDATE_PURPOSE, item.state, questionsOf(book, ids));
  const count = answers.get(countId);
  if (count?.type !== "choice") throw new SlotsFault(`${countId}: not a Choice answer`);
  const decided = decide(count, CLASSIFIER_TIE_RULE);
  const counted =
    "tie" in decided
      ? ("unsure" as const)
      : decided.pick === EDIT_COUNT_MORE
        ? EDIT_COUNT_MORE
        : EDIT_COUNTS.indexOf(decided.pick as (typeof EDIT_COUNTS)[number]) + 1;
  const rows = fixture.candidates.map((candidate) => {
    const answer = answers.get(`edit-candidate-${candidate.key}`);
    if (answer?.type !== "noul") throw new SlotsFault(`${candidate.key}: not a Noul answer`);
    return { candidate, answer: decideNoul(answer.noul, CLASSIFIER_TIE_RULE), yes: answer.noul };
  });
  const holding = new Set(
    rows.flatMap((row) => (row.answer === "yes" ? row.candidate.within : [])),
  );
  const read = (named: boolean, variant: boolean): EditTargetsReading => {
    // The corpus has no page picks.
    const given = rows.map(({ candidate, answer, yes }): EditCandidateAnswer => ({
      key: candidate.key,
      answer:
        named &&
        answer === "no" &&
        !holding.has(candidate.key) &&
        spells(item.request, candidate.name)
          ? "tie"
          : answer,
      yes,
      within: candidate.within,
      ...(candidate.shows === undefined ? {} : { shows: candidate.shows }),
    }));
    return readEditTargets(counted, variant ? withoutContainers(given) : given);
  };
  const reread = (variant: boolean): EditTargetsReading => {
    const given = read(false, variant);
    return given.kind === "ask" || (given.kind === "leave" && given.why === "none")
      ? read(true, variant)
      : given;
  };
  // A count of one takes the single path's target question instead of the form (row 5), its
  // picks cross-checked against the innermost yes and the tied answers (`controller.ts` 5097-5098,
  // 5136-5146).
  const countedOne = "pick" in decided && decided.pick === EDIT_COUNTS[0];
  const innermost = rows.flatMap((row) =>
    row.answer === "yes" && !holding.has(row.candidate.key) ? [row.candidate.key] : [],
  );
  const tied = rows.flatMap((row) => (row.answer === "tie" ? [row.candidate.key] : []));
  /** The targets chosen before their capability rounds: the candidate answers', or the focused round's. */
  let chosen: readonly string[] | undefined;
  const follow = async (
    reading: EditTargetsReading,
  ): Promise<{ readonly reading: SlotsReading; readonly path: "several" | "single" }> => {
    if (reading.kind === "leave") return { reading, path: "several" };
    if (reading.kind === "ask") {
      if (countedOne)
        return {
          reading: await singlePath(rounds, { offered: reading.offered, innermost, tied }),
          path: "single",
        };
      const form = { kind: "ask", why: "targets form", offered: reading.offered } as const;
      const targets =
        options.focus && typeof counted === "number" && counted > 1
          ? await focused(form, counted)
          : undefined;
      return targets === undefined
        ? { reading: form, path: "several" }
        : follow({ kind: "targets", targets });
    }
    chosen = reading.targets;
    const kinds = new Map(fixture.candidates.map((candidate) => [candidate.key, candidate.kind]));
    if (
      fixture.value !== undefined &&
      (reading.targets.length > 1 || kinds.get(reading.targets[0]!) === "collection")
    ) {
      const value = await asker.ask(ROUND_PURPOSE, editStateOf(fixture, item), [
        [VALUE_MEMBER, fixture.value],
      ]);
      const left = valueLeft(fixture, value);
      if (left !== undefined) return { reading: left, path: "several" };
    }
    return {
      reading: await capabilityRounds({ ...rounds, book }, reading.targets),
      path: "several",
    };
  };
  const today = reread(false);
  // A fault after the candidate round chose targets (a capability round a recorded run never
  // asked) keeps them, so `rescore` can judge them by their targets.
  const { reading, path } = await follow(today).catch((error: unknown) => {
    if (!(error instanceof SlotsFault) || chosen === undefined) throw error;
    return {
      reading: { kind: "fault", message: error.message } as SlotsReading,
      path: "several" as const,
    };
  });
  const result = {
    arm,
    several: severalDecision,
    path,
    reading,
    ...(chosen === undefined ? {} : { readTargets: chosen }),
    ...(focus === undefined ? {} : { focus }),
  };
  if (arm !== "A") return result;
  const other = reread(true);
  const variant: SlotsReading = sameTargets(today, other)
    ? reading
    : other.kind === "leave"
      ? other
      : other.kind === "ask"
        ? countedOne && path === "single"
          ? reading
          : { kind: "ask", why: "targets form", offered: other.offered }
        : { kind: "save", targets: other.targets, pairs: [], pairsUnknown: true };
  return { ...result, variant };
}

const ACTION_PHRASES: Readonly<Record<SlotsAction, string>> = {
  label: "Change the text that",
  prop: "Change a setting (a number, an on or off setting, or an option such as a variant) of",
  color: "Change the color of",
  size: "Make bigger or smaller",
  visibility: "Hide or show",
  remove: "Remove from the code",
  move: "Move to another place",
  fields: "Add fields to",
  slot: "Change a setting or a listed item of",
};

/** One pair's option text: the action and the thing, standing alone. */
export function slotsPairCriterion(candidate: SlotsCandidate, action: SlotsAction): string {
  return action === "label"
    ? `${ACTION_PHRASES.label} ${candidate.thing} shows`
    : `${ACTION_PHRASES[action]} ${candidate.thing}`;
}

const SLOT_INSTRUCTIONS = {
  B:
    "The latest request may ask for several changes to things that already exist. Each option is one change to one existing thing. " +
    "Up to four requested changes are supported; use keep in unused slots. Use each option once, and choose only a change the request asks for: " +
    "for a change to an element written inside another, choose the innermost element the request names, not one that only contains it.",
  B2:
    "The latest request may ask to change several things that already exist. Each option is one existing thing. " +
    "Up to four requested things are supported; use keep in unused slots. Use each thing once, however many changes the request asks of it, " +
    "and choose only a thing the request asks to change: for an element written inside another, choose the innermost element the request names, not one that only contains it.",
} as const;

/** The slot question N of an arm: the same Choice, numbered in its own text. */
export function slotQuestion(
  arm: "B" | "B2",
  slot: number,
  criteria: Readonly<Record<string, string>>,
): ClassifierChoiceQuestion {
  const what = arm === "B" ? "change" : "thing to change";
  return {
    type: "choice",
    instructions: `${SLOT_INSTRUCTIONS[arm]} Select requested ${what} ${slot}, in the user's requested sequence.`,
    criteria,
  };
}

/**
 * The slot options of arm B (pairs) or B2 (candidates): `keep` first, then whole candidates in the
 * project-wide tier's word-match order (collections and instances first, which the tier does not
 * order) while the options stay within `maxChoiceOptions` and one slot fits beside the state.
 */
export function slotOptions(
  arm: "B" | "B2",
  fixture: SlotsFixtureFacts,
  item: SlotsCaseFacts,
  configuration: ClassifierConfiguration,
): { readonly criteria: Readonly<Record<string, string>>; readonly offered: readonly string[] } {
  const byKey = new Map(fixture.candidates.map((candidate) => [candidate.key, candidate]));
  const ordered = [
    ...fixture.candidates.filter((candidate) => candidate.kind !== "element"),
    ...item.order.map((key) => byKey.get(key)!),
  ];
  const criteria: Record<string, string> = {
    [SLOT_KEEP]:
      arm === "B" ? "No additional requested change." : "No additional requested thing to change.",
  };
  const offered: string[] = [];
  const state = withoutOverview(item.state);
  for (const candidate of ordered) {
    const options: [string, string][] =
      arm === "B"
        ? candidate.actions.map((action) => [
            slotsPair(candidate.key, action),
            slotsPairCriterion(candidate, action),
          ])
        : [[candidate.key, candidate.thing]];
    if (options.length === 0) continue;
    if (Object.keys(criteria).length + options.length > configuration.maxChoiceOptions) break;
    const next = { ...criteria, ...Object.fromEntries(options) };
    const fits = packClassifierRequests(configuration, state, [
      ["slot-1", slotQuestion(arm, 1, next)],
    ]);
    if (!("chunks" in fits)) break;
    Object.assign(criteria, Object.fromEntries(options));
    offered.push(candidate.key);
  }
  return { criteria, offered };
}

/**
 * Arms B and B2: five identical slot Choices. A tie asks the user; slot 5 not `keep` means more
 * than four: leave; no pick leaves with none. B's picks are the pairs; B2's are the targets, whose
 * actions its capability rounds then ask. B asks its pairs' arguments after, unscored (§10).
 */
async function armSlots(
  arm: "B" | "B2",
  rounds: Omit<Rounds, "book">,
): Promise<Omit<SlotsArmRun, "calls">> {
  const { asker, fixture, item } = rounds;
  const { criteria, offered } = slotOptions(arm, fixture, item, asker.configuration);
  const ids = Array.from({ length: SLOTS_COUNT }, (_, index) => `slot-${index + 1}`);
  const answers = await asker.ask(
    arm === "B" ? "slots-pairs" : "slots-targets",
    item.state,
    ids.map((id, index) => [id, slotQuestion(arm, index + 1, criteria)] as const),
  );
  const base = { arm, offered };
  const picks: string[] = [];
  const tied: string[] = [];
  for (const id of ids) {
    const answer = answers.get(id);
    if (answer?.type !== "choice") throw new SlotsFault(`${id}: not a Choice answer`);
    const decision = decide(answer, CLASSIFIER_TIE_RULE);
    if ("tie" in decision) tied.push(...decision.tie.filter((key) => key !== SLOT_KEEP));
    else if (decision.pick !== SLOT_KEEP) {
      if (id === ids.at(-1)) return { ...base, reading: { kind: "leave", why: "too-many" } };
      picks.push(decision.pick);
    }
  }
  const keyOf = (option: string): string =>
    arm === "B" ? option.slice(0, option.lastIndexOf(":")) : option;
  if (tied.length > 0)
    return {
      ...base,
      reading: { kind: "ask", why: "slot tie", offered: [...new Set(tied.map(keyOf))] },
    };
  const chosen = [...new Set(picks)];
  if (chosen.length === 0) return { ...base, reading: { kind: "leave", why: "none" } };
  const book = new QuestionBook();
  if (arm === "B2")
    return { ...base, reading: await capabilityRounds({ ...rounds, book }, chosen) };
  const targets = [...new Set(chosen.map(keyOf))];
  // The chosen elements' arguments, after the slots: one batch, answers not scored.
  const byKey = new Map(fixture.candidates.map((candidate) => [candidate.key, candidate]));
  const spans = buildClassifierSpanPool(item.request);
  const argumentIds = chosen.flatMap((pair) => {
    const candidate = byKey.get(keyOf(pair))!;
    const action = pair.slice(pair.lastIndexOf(":") + 1);
    const capability = ELEMENT_EDIT_CAPABILITIES.find((row) => row.id === action);
    if (candidate.kind !== "element" || capability === undefined) return [];
    return capability.ask(book, spans, aboutOnce(book, candidate)).ids;
  });
  if (argumentIds.length > 0)
    await asker.ask("slots-arguments", editStateOf(fixture, item), questionsOf(book, argumentIds));
  return { ...base, reading: { kind: "save", targets, pairs: chosen as SlotsPair[] } };
}

const abouts = new WeakMap<QuestionBook, Map<string, ReturnType<typeof editQuestionTarget>>>();
/** One `about` per target in a book: `editQuestionTarget` registers the target's prefix once. */
function aboutOnce(book: QuestionBook, candidate: SlotsCandidate) {
  let byKey = abouts.get(book);
  if (byKey === undefined) abouts.set(book, (byKey = new Map()));
  let about = byKey.get(candidate.key);
  if (about === undefined) byKey.set(candidate.key, (about = editQuestionTarget(book, candidate)));
  return about;
}

/**
 * The shell variant of a fixture's facts: each candidate and element is also inside the layout
 * instances that render around it (`layouts`), outermost last. The controller does not read these;
 * scored offline only.
 */
export function withShellFacts(fixture: SlotsFixtureFacts): SlotsFixtureFacts {
  const merged = <
    T extends { readonly within?: readonly string[]; readonly layouts?: readonly string[] },
  >(
    row: T,
  ): T =>
    row.layouts === undefined || row.layouts.length === 0
      ? row
      : { ...row, within: [...(row.within ?? []), ...row.layouts] };
  return {
    ...fixture,
    candidates: fixture.candidates.map(merged),
    elements: Object.fromEntries(
      Object.entries(fixture.elements).map(([key, row]) => [key, merged(row)]),
    ),
  };
}

/**
 * Runs one arm over one case; a fault is a reading, a `SlotsStop` propagates. Arm A and its
 * variants plan a target with a setting on the fixture's element facts (`elements`,
 * `SlotsElementFactsFile`; a target without them is a fault) and carry their setting answers.
 */
export async function runSlotsArm(input: {
  readonly arm: SlotsArm;
  readonly client: ClassifierClient;
  readonly fixture: SlotsFixtureFacts;
  readonly item: SlotsCaseFacts;
  readonly elements?: Readonly<Record<string, SlotsElementFacts>>;
  readonly signal?: AbortSignal;
}): Promise<SlotsArmRun> {
  const asker = new Asker(input.client, input.signal ?? new AbortController().signal);
  const settings: SettingLog | undefined =
    input.arm === "B" || input.arm === "B2"
      ? undefined
      : { elements: input.elements ?? {}, answers: [] };
  const rounds = {
    asker,
    fixture: input.fixture,
    item: input.item,
    ...(settings === undefined ? {} : { settings }),
  };
  const withSettings = (run: Omit<SlotsArmRun, "calls">): Omit<SlotsArmRun, "calls"> =>
    settings === undefined || settings.answers.length === 0
      ? run
      : { ...run, settings: settings.answers };
  try {
    const run =
      input.arm === "B" || input.arm === "B2"
        ? await armSlots(input.arm, rounds)
        : await armA(rounds, input.arm);
    return { ...withSettings(run), calls: asker.calls };
  } catch (error) {
    if (!(error instanceof SlotsFault)) throw error;
    return {
      ...withSettings({ arm: input.arm, reading: { kind: "fault", message: error.message } }),
      calls: asker.calls,
    };
  }
}
