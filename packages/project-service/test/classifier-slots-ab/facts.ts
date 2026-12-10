// The captured facts the A/B arms run on (plan §3, Stage 1): per fixture, the candidates the
// controller's several-targets round asked about, with what arm A's reader and arm B's pairs need;
// per case, the state the controller sent and the hashes of its candidate-round requests, and the
// single path's requests.
import { createHash } from "node:crypto";

import type { ClassifierQuestion } from "@karst/classifier/client";
import type { SourceElementFactsV1 } from "../../src/source-element-edit.js";
import type { SlotsFixtureId } from "./project.js";

export const SLOTS_FACTS_FORMAT = "karst-classifier-slots-ab-facts-v6" as const;

/** An element capability (`ELEMENT_EDIT_CAPABILITIES`), a collection's new fields, or an instance's slot. */
export type SlotsAction =
  | "label"
  | "prop"
  | "color"
  | "size"
  | "visibility"
  | "remove"
  | "move"
  | "fields"
  | "slot";
export const SLOTS_ELEMENT_ACTIONS = [
  "label",
  "prop",
  "color",
  "size",
  "visibility",
  "remove",
  "move",
] as const satisfies readonly SlotsAction[];

export interface SlotsCandidate {
  /** The controller's candidate key: `col<n>`, an instance id, or `e<n>`. */
  readonly key: string;
  readonly kind: "collection" | "instance" | "element";
  /** What the user's form shows for it (`EditCandidate.label`). */
  readonly label: string;
  /**
   * The name arm A's reading looks for spelled out in the request: a collection's name, or an
   * element's whole rendered text (the controller's `spelledOut`). Absent when it has none.
   */
  readonly name?: string;
  /** What a question says of it: the candidate round's description (an element's without its source). */
  readonly thing: string;
  /** The candidate round's description, as `editCandidateQuestion` takes it. */
  readonly description: string;
  /** A collection's own candidate question. */
  readonly asks?: string;
  /** The candidates that hold it (`EditCandidateAnswer.within`). */
  readonly within: readonly string[];
  /**
   * The layout instances that render around it, outermost last: a template instance that owns a
   * layout route's component holds every page under that route, and what those pages render. The
   * controller does not read these (`within` is its own); the harness's shell variant adds them to
   * `within`. Absent when none does.
   */
  readonly layouts?: readonly string[];
  /** A template instance's collections (`EditCandidateAnswer.shows`). */
  readonly shows?: readonly string[];
  /**
   * The actions its facts allow (arm B's pairs): an element's capabilities but `label` without a
   * literal text or string property, and `remove` and `move` when it is no item root and sits
   * among an element's children; `fields` for a collection; `slot` for an instance.
   */
  readonly actions: readonly SlotsAction[];
}

/** One request the controller sent, by purpose, question ids and the hash of `{purpose, state, questions}`. */
export interface SlotsRecordedRequest {
  readonly purpose: string;
  readonly ids: readonly string[];
  readonly sha256: string;
}

/**
 * One element of the project as the single path's look-alike rule and row 5's cross-check read it
 * (`controller.ts` `alikeOf`, `singledOut`, `namesOf`, `accounts`): every element candidate, not
 * only the candidate round's.
 */
export interface SlotsElement {
  readonly tag: string;
  /** The controller's `shownText`: its whole rendered text as words a request can spell. */
  readonly name?: string;
  /** The component it is written in. */
  readonly component?: string;
  /**
   * The catalog component it renders as, by its catalog name: the one its `as` attribute or its
   * tag names, through imports, aliases and project modules (the controller's
   * `elementCatalogComponentV1`). Absent when neither names one; it then renders as its tag.
   */
  readonly catalog?: string;
  /** The elements that hold it (`EditCandidate.within`); absent when none does. */
  readonly within?: readonly string[];
  /** The layout instances that render around it (`SlotsCandidate.layouts`); absent when none does. */
  readonly layouts?: readonly string[];
}

export interface SlotsFixtureFacts {
  /** The scope nodes the capture answered yes. */
  readonly scope: readonly string[];
  /** Every element candidate of the project, by key: the single path's look-alikes come from these. */
  readonly elements: Readonly<Record<string, SlotsElement>>;
  /** The candidates of the several-targets round, in the controller's order. */
  readonly candidates: readonly SlotsCandidate[];
  /** The `changes` list the per-target capability round adds to the candidate round's state. */
  readonly changes: readonly string[];
  /**
   * The whole-request value question (`edit-cap-value`), present when the project has values: the
   * controller asks it alone before the rounds of several targets or of a collection.
   */
  readonly value?: ClassifierQuestion;
  /** One capability round: the case, its two targets in candidate order, the requests sent for them. */
  readonly probe: {
    readonly case: string;
    readonly targets: readonly [string, string];
    readonly requests: readonly SlotsRecordedRequest[];
  };
}

/** A target tier of the single path, in the order the controller walks it when each answers "none". */
export interface SlotsSingleTier {
  readonly id: string;
  /** The tier's own request when the controller asks it apart; absent when the edit round asked it. */
  readonly asked?: {
    readonly question: ClassifierQuestion;
    readonly request: SlotsRecordedRequest;
  };
}

/**
 * The controller's single path for one case (`edit-several` no, or a count of one that the
 * candidate answers do not settle): the edit round, then the tiers each page answer leads to.
 * Captured by running the controller once per page answer with every target question "none".
 */
export interface SlotsSingleFacts {
  /**
   * The edit round's questions in the order asked: the first tier, the page question, the
   * capabilities, the value and leftover checks. Empty when the first tier's question fits no
   * request and the turn refuses before asking (its one branch ends `unfit`).
   */
  readonly round: readonly (readonly [string, ClassifierQuestion])[];
  readonly requests: readonly SlotsRecordedRequest[];
  /** The page question's id when the round asks it. */
  readonly page?: string;
  /**
   * Per page answer (a page option's key, or the page question's "none", which a tie also takes):
   * the tiers walked, and what follows the last tier's "none": no target (`none`), the
   * project-wide question does not fit one request and the turn refuses (`unfit`), or the
   * component question over a partial shortlist (`component`, which the harness does not model).
   */
  readonly branches: Readonly<
    Record<
      string,
      { readonly tiers: readonly SlotsSingleTier[]; readonly end: "none" | "unfit" | "component" }
    >
  >;
}

export interface SlotsCaseFacts {
  readonly fixture: SlotsFixtureId;
  readonly request: string;
  /** The state of the candidate round, as sent. */
  readonly state: unknown;
  /**
   * The questions of the request that asks `edit-several` beside the scope Nouls (whose order
   * follows the request), sent with `state`: arm A's first call.
   */
  readonly several: Readonly<Record<string, ClassifierQuestion>>;
  /** The element candidates in the project-wide tier's word-match order for this request (`orderAndPackCandidates`). */
  readonly order: readonly string[];
  /** The candidate round's requests (`classifier-edit-candidates`), as sent. */
  readonly requests: readonly SlotsRecordedRequest[];
  readonly single: SlotsSingleFacts;
}

export interface SlotsFacts {
  readonly format: typeof SLOTS_FACTS_FORMAT;
  readonly fixtures: Readonly<Record<SlotsFixtureId, SlotsFixtureFacts>>;
  readonly cases: Readonly<Record<string, SlotsCaseFacts>>;
}

export const SLOTS_ELEMENT_FACTS_FORMAT = "karst-classifier-slots-ab-element-facts-v1" as const;

/**
 * What the controller reads of one element before its follow-up questions (`planElement`): the
 * host's element facts, and the excerpt the follow-up request's state shows (`element`).
 */
export interface SlotsElementFacts {
  readonly excerpt: string;
  readonly facts: SourceElementFactsV1;
}

/**
 * The element facts file (`element-facts.json`, beside the facts): per fixture, the facts of every
 * candidate element that has a setting (`prop` among its actions), and one probe of the
 * controller's follow-up request (`classifier-edit-element`) for a setting answered yes, which the
 * arms' setting question must reproduce byte for byte. Kept apart from the facts so a run on an
 * older facts file (a recorded run's own) reads the same element facts; each element's excerpt
 * must still end its candidate's description there.
 */
export interface SlotsElementFactsFile {
  readonly format: typeof SLOTS_ELEMENT_FACTS_FORMAT;
  readonly fixtures: Readonly<
    Partial<
      Record<
        SlotsFixtureId,
        {
          readonly elements: Readonly<Record<string, SlotsElementFacts>>;
          /** The probe: its case, the target answered yes to a setting, the follow-up requests sent. */
          readonly probe?: {
            readonly case: string;
            readonly target: string;
            readonly requests: readonly SlotsRecordedRequest[];
          };
        }
      >
    >
  >;
}

export function ownSlotsElementFacts(value: unknown, facts: SlotsFacts): SlotsElementFactsFile {
  const row = value as Partial<SlotsElementFactsFile> | null;
  if (row?.format !== SLOTS_ELEMENT_FACTS_FORMAT || typeof row.fixtures !== "object")
    throw new TypeError(`element facts must be a ${SLOTS_ELEMENT_FACTS_FORMAT} object`);
  const problems: string[] = [];
  for (const [name, fixture] of Object.entries(row.fixtures!)) {
    const candidates = new Map(
      (facts.fixtures[name as SlotsFixtureId]?.candidates ?? []).map((candidate) => [
        candidate.key,
        candidate,
      ]),
    );
    for (const [key, element] of Object.entries(fixture?.elements ?? {})) {
      const candidate = candidates.get(key);
      if (
        candidate !== undefined &&
        !candidate.description.endsWith(`, written as:\n${element.excerpt}`)
      )
        problems.push(`${name} ${key}: its excerpt does not end the candidate's description`);
    }
  }
  if (problems.length > 0)
    throw new TypeError(`element facts do not fit the facts:\n${problems.join("\n")}`);
  return row as SlotsElementFactsFile;
}

/** The hash a request is recorded and replayed by: its purpose, state and questions as sent. */
export function slotsRequestHash(request: {
  readonly purpose: string;
  readonly state: unknown;
  readonly questions: Readonly<Record<string, ClassifierQuestion>>;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        purpose: request.purpose,
        state: request.state,
        questions: request.questions,
      }),
    )
    .digest("hex");
}

/** The facts file's hash, which labels are bound to. */
export function slotsFactsHash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * The file form: each case's single path with its long strings (the target questions' criteria,
 * mostly the same element texts across tiers and cases) replaced by `{"$": n}`, an index into
 * `texts`. Key order is kept, so a request rebuilt from the file hashes as it was sent.
 */
interface SlotsFactsFile extends Omit<SlotsFacts, "cases"> {
  readonly texts: readonly string[];
  readonly cases: Readonly<Record<string, Omit<SlotsCaseFacts, "single"> & { single: unknown }>>;
}

const POOLED = 64;

/** The facts as the file holds them. */
export function slotsFactsFile(facts: SlotsFacts): SlotsFactsFile {
  const texts: string[] = [];
  const index = new Map<string, number>();
  const pool = (value: unknown): unknown => {
    if (typeof value === "string" && value.length >= POOLED) {
      let at = index.get(value);
      if (at === undefined) index.set(value, (at = texts.push(value) - 1));
      return { $: at };
    }
    if (Array.isArray(value)) return value.map(pool);
    if (typeof value === "object" && value !== null)
      return Object.fromEntries(Object.entries(value).map(([key, row]) => [key, pool(row)]));
    return value;
  };
  const cases = Object.fromEntries(
    Object.entries(facts.cases).map(([id, item]) => [id, { ...item, single: pool(item.single) }]),
  );
  return { format: facts.format, fixtures: facts.fixtures, texts, cases };
}

/**
 * The recorded request hashes of each case of a facts file of any format version: its candidate
 * round's, its single path's round and tiers'. A rescore from a run on older facts reads which
 * requests today's facts send differently.
 */
export function slotsRecordedHashes(value: unknown): ReadonlyMap<string, ReadonlySet<string>> {
  const row = value as {
    readonly texts?: readonly string[];
    readonly cases?: Readonly<Record<string, { readonly requests?: unknown; single?: unknown }>>;
  };
  const texts = row.texts ?? [];
  const hashes = new Map<string, Set<string>>();
  const walk = (value: unknown, into: Set<string>): void => {
    if (Array.isArray(value)) for (const item of value) walk(item, into);
    else if (typeof value === "object" && value !== null) {
      const sha = (value as { sha256?: unknown }).sha256;
      if (typeof sha === "string") into.add(sha);
      else if (sha !== null && typeof sha === "object" && "$" in sha)
        into.add(texts[(sha as { $: number }).$]!);
      for (const [key, item] of Object.entries(value)) if (key !== "sha256") walk(item, into);
    }
  };
  for (const [id, item] of Object.entries(row.cases ?? {})) {
    const into = new Set<string>();
    walk([item.requests, item.single], into);
    hashes.set(id, into);
  }
  return hashes;
}

export function ownSlotsFacts(value: unknown): SlotsFacts {
  const row = value as Partial<SlotsFactsFile> | null;
  if (
    row?.format !== SLOTS_FACTS_FORMAT ||
    typeof row.fixtures !== "object" ||
    !row.cases ||
    !Array.isArray(row.texts)
  )
    throw new TypeError(`facts must be a ${SLOTS_FACTS_FORMAT} object`);
  const texts = row.texts;
  const unpool = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(unpool);
    if (typeof value !== "object" || value === null) return value;
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === "$") return texts[(value as { $: number }).$];
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, unpool(item)]));
  };
  const cases = Object.fromEntries(
    Object.entries(row.cases).map(([id, item]) => [id, { ...item, single: unpool(item.single) }]),
  );
  return { format: row.format, fixtures: row.fixtures, cases } as SlotsFacts;
}
