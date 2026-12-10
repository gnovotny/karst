// The resolve_target helper: find the source site a user's words
// describe. Candidates come from the source facts seam over the observation the standard target
// surface made, so every returned address names a site of that observation. An address handle or a
// unique exact name decides without the classifier. Otherwise the classifier ranks the candidates in one Choice with
// "none":
// - Components, declarations, routes and a request with no kind are never shortlisted. All
//   candidates fit the classifier's limits as one Choice, or the request refuses KST_RESOLVE_TARGET_TOO_MANY_OPTIONS. "None" therefore
//   means none of all candidates, which placement reads as "create".
// - JSX elements over the limits are a word-ordered shortlist. A site classifier finds likely in it
//   decides. Any other answer continues, since the elements left out were not offered: one Choice
//   over the components holding elements, then one over the elements of the component classifier picks,
//   or of every tied component together.
// - A caller's component filter narrows the component candidates first. Its "none" is none of the
//   listed components; the classifier's placement, its one caller, then reruns over all.
import {
  authoredSiteRefKey,
  joinAuthoredSiteHandle,
  parseAuthoredSiteHandle,
  type AuthoredSiteAddress,
} from "@karst/atlas";
import {
  sourceTargetFactsV1,
  type ResolveTargetMatchV1,
  type ResolveTargetRequestV1,
  type ResolveTargetResultV1,
  type SourceTargetResolveTargetPortV1,
  type SourceTargetToolObservationV1,
} from "@karst/authoring-surface/source-target-tools";
import {
  sourceJsxPreviewsV1,
  type SourceComponentRefV1,
  type SourceFactsV1,
} from "@karst/authoring-surface/source-facts";
import { ownSourceRouteRefV1 } from "@karst/authoring-surface/source-route-ref";

import {
  sourceCandidatesV1,
  type SourceCandidateV1,
} from "@karst/authoring-surface/source-candidates";
import type {
  ClassifierChoiceAnswer,
  ClassifierChoiceQuestion,
  ClassifierClient,
  ClassifierConfiguration,
  ClassifierRequest,
  ClassifierResult,
} from "./client.js";
import { decide, CLASSIFIER_TIE_RULE } from "./rounds.js";
import {
  orderAndPackCandidates,
  packCandidateGroups,
  TARGET_COMPONENT_INSTRUCTIONS_V1,
  TARGET_COMPONENT_NONE_V1,
  TARGET_ELEMENT_INSTRUCTIONS_V1,
  TARGET_SITE_INSTRUCTIONS_V1,
  TARGET_SITE_NONE_V1,
  type CandidateChoiceBudgetV1,
  type PackedOptionsV1,
} from "./target-candidates.js";

/** The classifier's top site is `resolved` only at or above this probability; below it the answer is ambiguous. */
const RESOLVE_TARGET_RESOLVED_MIN_V1 = 0.5;
/** A Choice that must hold every option does not fit the classifier's limits. No option is dropped to make it fit. */
const RESOLVE_TARGET_SHORTLIST_CODE = "KST_RESOLVE_TARGET_TOO_MANY_OPTIONS" as const;

const NONE = "none";
/** Question ids: the candidates, then past an element shortlist the components and the chosen ones' elements. */
const QUESTION = "target";
const COMPONENT_QUESTION = "target-component";
const ELEMENT_QUESTION = "target-element";

function coded(
  code: string,
  message: string,
  repair: { readonly id: string; readonly params: Record<string, unknown> },
): Error {
  return Object.assign(new Error(message), {
    code,
    fault: "user" as const,
    repair: Object.freeze(repair),
  });
}

type TargetReasonV1 = "missing-target" | "stale-address" | "non-member-address" | "wrong-row-kind";

/** KST_SOURCE_TARGET_NOT_FOUND naming resolve_target. */
function unavailable(reason: TargetReasonV1, target: unknown): Error {
  const message =
    reason === "stale-address"
      ? "the address's container changed or its roster is no longer indexed; reread it"
      : reason === "wrong-row-kind"
        ? "the address names a different kind of source unit"
        : "the requested source target is unavailable on this accepted basis";
  return coded("KST_SOURCE_TARGET_NOT_FOUND", message, {
    id: "reread-source-basis",
    params: { component: "resolve_target", reason, target },
  });
}

function sameAddress(left: AuthoredSiteAddress, right: AuthoredSiteAddress): boolean {
  return (
    left.rosterId === right.rosterId &&
    authoredSiteRefKey(left.ref) === authoredSiteRefKey(right.ref)
  );
}

/** Exact names a description can give: a component name, a bound name, a tag or `<tag>`. */
function namesOf(candidate: SourceCandidateV1): readonly string[] {
  if (candidate.kind === "route") return [candidate.ref.fullPath];
  if (candidate.kind === "component") return [candidate.ref.name];
  if (candidate.kind === "declaration")
    return candidate.bindings.map((binding) => binding.localName);
  return candidate.tag === undefined ? [] : [candidate.tag, candidate.label];
}

function matchOf(candidate: SourceCandidateV1, probability: number): ResolveTargetMatchV1 {
  return Object.freeze({
    address: candidate.address,
    probability,
    kind: candidate.kind,
    label: candidate.label,
    module: candidate.module,
    ...(candidate.kind === "component"
      ? { component: candidate.ref }
      : candidate.component === undefined
        ? {}
        : { component: candidate.component }),
  });
}

function decided(candidate: SourceCandidateV1, by: "address" | "name"): ResolveTargetResultV1 {
  return Object.freeze({
    outcome: "resolved",
    decidedBy: by,
    matches: Object.freeze([matchOf(candidate, 1)]),
    noneFits: null,
    offered: 0,
  });
}

/**
 * A description that parses as an address handle is decided here and never ranked: the candidate
 * it names on this roster, or a KST_SOURCE_TARGET_NOT_FOUND refusal for that address.
 */
function byAddress(
  facts: SourceFactsV1,
  request: ResolveTargetRequestV1,
  keep: (candidate: SourceCandidateV1) => boolean,
): ResolveTargetResultV1 | undefined {
  let route: ReturnType<typeof ownSourceRouteRefV1> | undefined;
  try {
    route = ownSourceRouteRefV1(JSON.parse(request.description));
  } catch {
    /* An ordinary description or structural handle. */
  }
  if (route !== undefined) {
    if (
      facts.modules.find((module) => module.path === route.path)?.contentHash !== route.sourceHash
    ) {
      throw unavailable("stale-address", route);
    }
    const found = sourceCandidatesV1(facts, "route").find(
      (candidate) =>
        candidate.kind === "route" &&
        candidate.ref.path === route.path &&
        candidate.ref.fullPath === route.fullPath &&
        candidate.ref.occurrence.length === route.occurrence.length &&
        candidate.ref.occurrence.every((index, at) => index === route.occurrence[at]),
    );
    if (found === undefined) throw unavailable("non-member-address", route);
    if (
      (request.kind !== undefined && request.kind !== "route") ||
      (request.module !== undefined && found.module.path !== request.module)
    ) {
      throw unavailable("wrong-row-kind", route);
    }
    return decided(found, "address");
  }
  // A handle may end with the tag a read prints after its short handle.
  const joined = joinAuthoredSiteHandle(undefined, request.description);
  if (!joined.ok && joined.reason === "tag-mismatch")
    throw unavailable("non-member-address", request.description);
  let address: AuthoredSiteAddress;
  try {
    address = parseAuthoredSiteHandle(joined.ok ? joined.handle : request.description);
  } catch {
    return undefined;
  }
  if (address.rosterId !== facts.roster.rosterId)
    throw unavailable("stale-address", request.description);
  const found = sourceCandidatesV1(facts).find(
    (candidate) => !("kind" in candidate.address) && sameAddress(candidate.address, address),
  );
  // A filtered-out component is not a member of the list the request reads.
  if (found !== undefined && !keep(found))
    throw unavailable("non-member-address", request.description);
  if (found === undefined) {
    throw unavailable(
      facts.rows.some((row) => sameAddress(row.address, address))
        ? "wrong-row-kind"
        : "non-member-address",
      request.description,
    );
  }
  if (
    (request.kind !== undefined && found.kind !== request.kind) ||
    (request.module !== undefined && found.module.path !== request.module)
  ) {
    throw unavailable("wrong-row-kind", request.description);
  }
  return decided(found, "address");
}

/** The component filter of a port call as a predicate: every candidate passes without one. */
function keepOf(
  components: readonly SourceComponentRefV1[] | undefined,
): (candidate: SourceCandidateV1) => boolean {
  if (components === undefined) return () => true;
  const listed = new Set(components.map((ref) => JSON.stringify([ref.path, ref.name])));
  return (candidate) =>
    candidate.kind !== "component" ||
    listed.has(JSON.stringify([candidate.ref.path, candidate.ref.name]));
}

type ResolveTargetLimitsV1 = Pick<
  ClassifierConfiguration,
  "maxChoiceOptions" | "maxStateAndQuestionTokens" | "maxRequestTokens"
>;

/**
 * A request up to its first question: decided without the classifier (an address handle, a unique
 * exact name, no candidate), or the candidates and the first Choice packed within `limits`.
 */
function prepare(
  facts: SourceFactsV1,
  request: ResolveTargetRequestV1,
  limits: ResolveTargetLimitsV1,
  components?: readonly SourceComponentRefV1[],
):
  | { readonly decided: ResolveTargetResultV1 }
  | {
      readonly candidates: readonly SourceCandidateV1[];
      readonly elements: boolean;
      readonly site: CandidateChoiceBudgetV1;
      readonly first: PackedOptionsV1<SourceCandidateV1>;
      readonly state: { readonly description: string };
      readonly budget: (id: string, instructions: string, none: string) => CandidateChoiceBudgetV1;
    } {
  const keep = keepOf(components);
  const addressed = byAddress(facts, request, keep);
  if (addressed !== undefined) return { decided: addressed };
  if (
    request.module !== undefined &&
    !facts.modules.some((module) => module.path === request.module)
  ) {
    throw unavailable("missing-target", { kind: "module", path: request.module });
  }
  const candidates = sourceCandidatesV1(facts, request.kind).filter(
    (candidate) =>
      (request.module === undefined || candidate.module.path === request.module) && keep(candidate),
  );
  if (candidates.length === 0) {
    return {
      decided: Object.freeze({
        outcome: "none-fits",
        decidedBy: "no-candidates",
        matches: Object.freeze([]),
        noneFits: null,
        offered: 0,
      }),
    };
  }
  const named = candidates.filter((candidate) => namesOf(candidate).includes(request.description));
  if (named.length === 1) return { decided: decided(named[0]!, "name") };
  const state = { description: request.description };
  const budget = (id: string, instructions: string, none: string): CandidateChoiceBudgetV1 => ({
    limits,
    state,
    id,
    question: { type: "choice", instructions, criteria: { [NONE]: none } },
  });
  const elements = request.kind === "jsx-site";
  const site = budget(
    QUESTION,
    elements ? TARGET_ELEMENT_INSTRUCTIONS_V1 : TARGET_SITE_INSTRUCTIONS_V1,
    TARGET_SITE_NONE_V1,
  );
  return {
    candidates,
    elements,
    site,
    first: orderAndPackCandidates({ description: request.description, candidates, budget: site }),
    state,
    budget,
  };
}

/** Only elements are shortlisted, and a shortlist needs at least one option: any other first Choice must hold every candidate. */
const mustBeWhole = (elements: boolean, first: PackedOptionsV1<unknown>): boolean =>
  !elements || first.options.length === 0;

/**
 * Whether the port refuses `request` KST_RESOLVE_TARGET_TOO_MANY_OPTIONS before asking the classifier anything: its candidates,
 * after the `components` filter, do not fit one Choice within `limits`, and the request is not one
 * for elements, which are shortlisted. A request the port decides without the classifier, or
 * refuses another way, does not.
 */
export function resolveTargetOverflowsV1(input: {
  readonly observation: SourceTargetToolObservationV1;
  readonly request: ResolveTargetRequestV1;
  readonly limits: ResolveTargetLimitsV1;
  readonly components?: readonly SourceComponentRefV1[];
}): boolean {
  let prepared: ReturnType<typeof prepare>;
  try {
    prepared = prepare(
      sourceTargetFactsV1(input.observation, "resolve_target"),
      input.request,
      input.limits,
      input.components,
    );
  } catch {
    return false;
  }
  return (
    !("decided" in prepared) &&
    mustBeWhole(prepared.elements, prepared.first) &&
    prepared.first.rest.length > 0
  );
}

/** One answered Choice: its options most likely first, `none` among them. */
interface AskedV1 {
  readonly answer: ClassifierChoiceAnswer;
  readonly ranked: readonly (readonly [key: string, probability: number])[];
  readonly none: number;
}

/**
 * The resolve_target port over one classifier client, within that client's limits.
 *
 * A result that took several questions reports `noneFits` from the last question the classifier answered, and
 * `offered` as the candidate sites its questions covered: the options of the first question, or
 * every candidate once the shortlist continued to the component question.
 */
export function createResolveTargetPortV1(input: {
  readonly client: ClassifierClient;
}): SourceTargetResolveTargetPortV1 {
  return async ({ observation, request, components, signal }) => {
    const facts = sourceTargetFactsV1(observation, "resolve_target");
    const prepared = prepare(facts, request, input.client.configuration, components);
    if ("decided" in prepared) return prepared.decided;
    const { candidates, elements, site, first, state, budget } = prepared;
    /** The options that must all be offered, or the refusal when they do not fit one Choice. */
    const whole = <T>(packed: PackedOptionsV1<T>): PackedOptionsV1<T> => {
      if (packed.rest.length === 0) return packed;
      const actual = packed.options.length + packed.rest.length;
      throw coded(
        RESOLVE_TARGET_SHORTLIST_CODE,
        `${actual} options exceed the ${packed.options.length} that fit one classifier Choice; supply kind or module, or name the site exactly`,
        { id: "narrow-resolve-target", params: { limit: packed.options.length, actual } },
      );
    };
    const ask = async (
      id: string,
      question: ClassifierChoiceQuestion,
      packed: PackedOptionsV1<unknown>,
    ): Promise<AskedV1> => {
      const criteria = {
        ...Object.fromEntries(packed.options.map((option) => [option.key, option.criterion])),
        ...question.criteria,
      };
      const answer = await input.client.ask({
        purpose: "resolve_target",
        state,
        questions: { [id]: { ...question, criteria } },
        ...(signal === undefined ? {} : { signal }),
      });
      if (!answer.ok) {
        throw coded(answer.code, `The classifier is unavailable: ${answer.message}`, {
          id: "configure-classifier",
          params: { reason: answer.reason },
        });
      }
      const choice = answer.answers[id];
      if (choice?.type !== "choice")
        throw new Error("The classifier answered resolve_target without its choice");
      const order = Object.keys(criteria);
      return {
        answer: choice,
        none: choice.probabilities[NONE] ?? 0,
        ranked: order
          .map((key) => [key, choice.probabilities[key] ?? 0] as const)
          .sort(
            (left, right) => right[1] - left[1] || order.indexOf(left[0]) - order.indexOf(right[0]),
          ),
      };
    };
    const result = (
      asked: AskedV1,
      packed: PackedOptionsV1<SourceCandidateV1>,
      offered: number,
    ): ResolveTargetResultV1 => {
      const options = new Map(packed.options.map((option) => [option.key, option.item]));
      const top = asked.ranked[0]!;
      if (top[1] >= RESOLVE_TARGET_RESOLVED_MIN_V1) {
        return Object.freeze(
          top[0] === NONE
            ? {
                outcome: "none-fits",
                decidedBy: "classifier",
                matches: Object.freeze([]),
                noneFits: asked.none,
                offered,
              }
            : {
                outcome: "resolved",
                decidedBy: "classifier",
                matches: Object.freeze([matchOf(options.get(top[0])!, top[1])]),
                noneFits: asked.none,
                offered,
              },
        );
      }
      // No site is likely enough: the two most likely, without "none" (so one when "none" is among them).
      const picked = asked.ranked
        .slice(0, 2)
        .filter(([key]) => key !== NONE)
        .map(([key, probability]) => matchOf(options.get(key)!, probability));
      return Object.freeze({
        outcome: "ambiguous",
        decidedBy: "classifier",
        matches: Object.freeze(picked),
        noneFits: asked.none,
        offered,
      });
    };

    if (mustBeWhole(elements, first)) whole(first);
    const asked = await ask(QUESTION, site.question, first);
    const top = asked.ranked[0]!;
    // A shortlist that left elements out ends the search only with a likely site: neither "none"
    // nor an unsure answer speaks for the elements classifier was not shown.
    if (first.rest.length === 0 || (top[0] !== NONE && top[1] >= RESOLVE_TARGET_RESOLVED_MIN_V1)) {
      return result(asked, first, first.options.length);
    }

    // Every element stays reachable through its component.
    const texts = new Map(
      [
        ...sourceJsxPreviewsV1(
          facts,
          facts.rows.filter(
            (row) =>
              row.row.kind === "element" &&
              (request.module === undefined || row.coverage.path === request.module),
          ),
        ),
      ].map(([row, preview]) => [authoredSiteRefKey(row.address.ref), preview.text]),
    );
    const holder = budget(
      COMPONENT_QUESTION,
      TARGET_COMPONENT_INSTRUCTIONS_V1,
      TARGET_COMPONENT_NONE_V1,
    );
    const groups = whole(
      packCandidateGroups({
        description: request.description,
        candidates,
        budget: holder,
        text: (candidate) =>
          "rosterId" in candidate.address
            ? texts.get(authoredSiteRefKey(candidate.address.ref))
            : undefined,
      }),
    );
    const held = await ask(COMPONENT_QUESTION, holder.question, groups);
    // The controller's tie rule: the component classifier picks, or every tied one, so that "none" among
    // their elements covers each component the classifier did not set aside. Only a picked "none" ends here.
    const decision = decide(held.answer, CLASSIFIER_TIE_RULE);
    if ("pick" in decision && decision.pick === NONE) {
      return Object.freeze({
        outcome: "none-fits",
        decidedBy: "classifier",
        matches: Object.freeze([]),
        noneFits: held.none,
        offered: candidates.length,
      });
    }
    const keys = "pick" in decision ? [decision.pick] : decision.tie;
    const chosen = groups.options
      .filter((option) => keys.includes(option.key))
      .flatMap((option) => option.item.candidates);
    const last = whole(
      orderAndPackCandidates({
        description: request.description,
        candidates: chosen,
        budget: { ...site, id: ELEMENT_QUESTION },
      }),
    );
    return result(await ask(ELEMENT_QUESTION, site.question, last), last, candidates.length);
  };
}

/**
 * The classifier as serving holds it: the client over the stores Settings uses, logging to their
 * wire log. Authoring classifies (`resolve_target`) only through these requests, so it builds no
 * classifier stores and every wire-log and settings write stays in serving's one queue per path.
 */
export interface ServingClassifierV1 {
  /** The client's limits, as data: authoring packs its questions within them. */
  readonly configuration: ClassifierConfiguration;
  /** Request: helpers are on and Pi has a credential for the classifier provider; unreadable files count as off. */
  helpersEnabled(): Promise<boolean>;
  /** Request: one classifier call; `signal` aborts it. */
  ask(request: Omit<ClassifierRequest, "signal">, signal?: AbortSignal): Promise<ClassifierResult>;
}

/** `resolve_target` over serving's classifier. */
export function resolveTargetOverServingV1(
  serving: ServingClassifierV1,
): SourceTargetResolveTargetPortV1 {
  return createResolveTargetPortV1({
    client: {
      configuration: serving.configuration,
      ask: ({ signal, ...request }) => serving.ask(request, signal),
    },
  });
}
