// Stage 1: the real controller over each fixture project with a scripted transport, which answers
// the request kind `edit`, `edit-several` yes and the scope Nouls by the fixture's page
// (`SLOTS_SCOPE`), and every candidate no. Each case's candidate round is recorded as sent. What
// the controller computes but never sends (each candidate's `within` and `shows`, the actions an
// element's facts allow, the word-match order) is read here from the same catalog session and
// semantic facts, as the controller reads them. The single path is captured the same way with
// `edit-several` no, once per page answer. No network: the transport is an injected fetch.
import { authoredSiteRefKey } from "@karst/atlas";
import { sourceJsxPreviewsV1 } from "@karst/authoring-surface/source-facts";
import { resolutionCacheV1 } from "@karst/nf-core";

import {
  createClassifierClient,
  type ClassifierClient,
  type ClassifierQuestion,
  type ClassifierRequest,
} from "@karst/classifier/client";
import { ELEMENT_EDIT_CAPABILITIES } from "@karst/classifier/element-edits";
import { elementCatalogComponentV1 } from "@karst/classifier/controller";
import { EDIT_PAGE_ID } from "@karst/classifier/page-targets";
import {
  EDIT_NONE,
  EDIT_ONE_TARGET,
  EDIT_TARGET_COMPONENT_ID,
  EDIT_TARGET_ID,
  EDIT_TARGET_PAGE_ID,
  EDIT_TARGET_TIER_IDS,
  QuestionBook,
} from "@karst/classifier/rounds";
import { buildClassifierSpanPool } from "@karst/classifier/spans";
import { orderAndPackCandidates } from "@karst/classifier/target-candidates";
import { routePagesV1 } from "@karst/authoring-surface/route-pages";
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../../src/session-catalog-values.js";
import type { SourceElementFactsV1 } from "../../src/source-element-edit.js";
import {
  sourceCandidatesV1,
  type SourceCandidateV1,
} from "@karst/authoring-surface/source-candidates";
import { projectNfWritablePathV1 } from "@karst/authoring-surface/source-write-paths";
import { apiKeySelection } from "../helpers/api-key-selection.js";
import { SLOTS_CAPABILITY_PROBES, SLOTS_SCOPE, type SlotsCase } from "./corpus.js";
import {
  SLOTS_ELEMENT_ACTIONS,
  SLOTS_ELEMENT_FACTS_FORMAT,
  SLOTS_FACTS_FORMAT,
  slotsRequestHash,
  type SlotsElementFactsFile,
  type SlotsAction,
  type SlotsCandidate,
  type SlotsCaseFacts,
  type SlotsFacts,
  type SlotsElement,
  type SlotsFixtureFacts,
  type SlotsRecordedRequest,
  type SlotsSingleFacts,
  type SlotsSingleTier,
} from "./facts.js";
import {
  openSlotsProject,
  SLOTS_FIXTURES,
  type SlotsFixtureId,
  type SlotsProject,
} from "./project.js";

const CANDIDATE_PURPOSE = "classifier-edit-candidates";
const ROUND_PURPOSE = "classifier-edit-round";
/** The controller's follow-up request about one element (`planElement`). */
export const ELEMENT_PURPOSE = "classifier-edit-element";
/** The whole-request value question the controller asks before several targets' rounds when the project has values. */
export const VALUE_MEMBER = "edit-cap-value";
const THING = "\nThe thing: ";
const ASKS = "Does the latest request ask to add fields to ";

/** What the controller derives per candidate key, read from the head's catalog session and facts. */
interface Inventory {
  readonly kinds: ReadonlyMap<string, SlotsCandidate["kind"]>;
  readonly within: ReadonlyMap<string, readonly string[]>;
  readonly shows: ReadonlyMap<string, readonly string[]>;
  readonly actions: ReadonlyMap<string, readonly SlotsAction[]>;
  readonly names: ReadonlyMap<string, string>;
  readonly labels: ReadonlyMap<string, string>;
  readonly elements: ReadonlyMap<string, SourceCandidateV1>;
  /** Every element as the single path's look-alike rule reads it. */
  readonly table: Readonly<Record<string, SlotsElement>>;
  /** The layout instances around each candidate (`SlotsCandidate.layouts`). */
  readonly layouts: ReadonlyMap<string, readonly string[]>;
  /** Each element candidate's host facts, as the controller's `assess` reads them. */
  readonly elementFacts: ReadonlyMap<string, SourceElementFactsV1>;
}

/**
 * The controller's candidate inventory (`controller.ts`, the edit path's element, instance and
 * collection candidates), re-derived from the same reads: elements outside every owned declaration
 * and every mount, in a writable module, keyed `e<n>` in the facts' order; `within` as its
 * `enclosing`; `shows` as its `showsFields` or `declares`.
 */
async function inventoryOf(project: SlotsProject): Promise<Inventory> {
  const observed = await project.observe();
  const semantic = observed.semantic;
  if (semantic === undefined)
    throw new Error(`${project.id}: the observation has no semantic facts`);
  const session = await project.catalog();
  if ("kind" in session) throw new Error(`${project.id}: ${JSON.stringify(session)}`);
  const ownedRead = session.ownedDeclarations();
  const collectionsRead = session.collections();
  const listed = session.instances({ kind: "list" });
  if (
    ownedRead.kind !== "owned" ||
    collectionsRead.kind !== "collections" ||
    listed.kind !== "listed"
  )
    throw new Error(`${project.id}: ${JSON.stringify([ownedRead, collectionsRead, listed])}`);
  const owned = ownedRead.declarations;
  const collections = collectionsRead.collections;
  const instances = listed.instances;
  const jsx = sourceCandidatesV1(semantic, "jsx-site");
  const siteKey = (candidate: SourceCandidateV1): string =>
    "rosterId" in candidate.address ? authoredSiteRefKey(candidate.address.ref) : "";
  const elementRows = semantic.rows.filter((row) => row.row.kind === "element");
  const rowOf = new Map(elementRows.map((row) => [authoredSiteRefKey(row.address.ref), row]));
  const previews = sourceJsxPreviewsV1(semantic, elementRows);
  /** The controller's `shownText`: the rendered text as words a request can spell. */
  const shownText = (candidate: SourceCandidateV1): string | undefined => {
    const row = rowOf.get(siteKey(candidate));
    const raw = row === undefined ? undefined : previews.get(row)?.text;
    const text =
      raw === undefined || raw.replace(/\{…\}/gu, "").trim() === ""
        ? undefined
        : raw.replace(/\{…\}/gu, " ");
    return text?.endsWith("…") === true ? text.slice(0, -1).replace(/\S*$/u, "") : text;
  };
  const tagged = (
    candidate: SourceCandidateV1,
  ): { readonly path: string; readonly name: string } | undefined => {
    if (
      candidate.kind !== "jsx-site" ||
      candidate.head.kind !== "component" ||
      candidate.head.members !== undefined
    )
      return undefined;
    const local = candidate.head.binding;
    const binding = semantic.modules
      .find((module) => module.path === local.modulePath)
      ?.imports.find((row) => row.local === local.localName);
    const path =
      binding === undefined
        ? local.modulePath
        : binding.target.kind === "project"
          ? binding.target.target
          : null;
    return path === null
      ? undefined
      : { path, name: binding === undefined ? local.localName : binding.imported };
  };
  const mounted = (candidate: SourceCandidateV1): string | undefined => {
    const declaration = tagged(candidate);
    return declaration === undefined
      ? undefined
      : owned.find((row) => row.path === declaration.path && row.name === declaration.name)
          ?.instance;
  };
  const elements: SourceCandidateV1[] = [];
  const mounts = new Map<string, SourceCandidateV1[]>();
  for (const candidate of jsx) {
    const row = rowOf.get(siteKey(candidate));
    if (row === undefined || candidate.kind !== "jsx-site") continue;
    const owner = owned.find(
      (declaration) =>
        declaration.path === row.coverage.path &&
        declaration.index === row.row.occurrencePath[0]?.index,
    );
    if (owner !== undefined) continue;
    const mount = mounted(candidate);
    if (mount !== undefined) mounts.set(mount, [...(mounts.get(mount) ?? []), candidate]);
    else if (candidate.tag !== undefined && projectNfWritablePathV1(row.coverage.path))
      elements.push(candidate);
  }
  const elementKeys = new Map(elements.map((candidate, index) => [candidate, `e${index}`]));
  const jsxOf = new Map(jsx.map((candidate) => [siteKey(candidate), candidate]));
  const componentKey = (path: string, name: string): string => `${path}\0${name}`;
  const uses = new Map<string, SourceCandidateV1[]>();
  for (const candidate of jsx) {
    const declaration = tagged(candidate);
    if (declaration === undefined) continue;
    const id = componentKey(declaration.path, declaration.name);
    uses.set(id, [...(uses.get(id) ?? []), candidate]);
  }
  const enclosing = (candidate: SourceCandidateV1): string[] => {
    const within = new Set<string>();
    const seen = new Set<SourceCandidateV1>();
    for (let at = candidate; at.kind === "jsx-site" && !seen.has(at);) {
      seen.add(at);
      const used =
        at.parent !== null || at.component === undefined
          ? undefined
          : uses.get(componentKey(at.component.path, at.component.name));
      const parent =
        at.parent !== null
          ? jsxOf.get(authoredSiteRefKey(at.parent.ref))
          : used?.length === 1
            ? used[0]
            : undefined;
      if (parent === undefined) break;
      const key = elementKeys.get(parent);
      if (key !== undefined) within.add(key);
      at = parent;
    }
    within.delete(elementKeys.get(candidate) ?? "");
    return [...within];
  };
  const kinds = new Map<string, SlotsCandidate["kind"]>();
  const within = new Map<string, readonly string[]>();
  const shows = new Map<string, readonly string[]>();
  const actions = new Map<string, readonly SlotsAction[]>();
  const names = new Map<string, string>();
  const labels = new Map<string, string>();
  const collectionKeys = collections.map((_, index) => `col${index}`);
  for (const [index, key] of collectionKeys.entries()) {
    names.set(key, collections[index]!.name);
    labels.set(key, `fields of collection ${collections[index]!.name}`);
    kinds.set(key, "collection");
    within.set(key, []);
    actions.set(key, ["fields"]);
  }
  for (const row of instances) {
    labels.set(row.id, `${row.name} (${row.item}) in ${row.path}`);
    kinds.set(row.id, "instance");
    within.set(row.id, [...new Set((mounts.get(row.id) ?? []).flatMap(enclosing))]);
    shows.set(
      row.id,
      collections.flatMap((collection, index) =>
        collection.places.some(
          (place) => place.class !== "hand-written" && place.instance === row.id,
        ) ||
        owned.some(
          (declaration) =>
            declaration.instance === row.id &&
            declaration.path === collection.declaration.path &&
            declaration.index === collection.declaration.index,
        )
          ? [collectionKeys[index]!]
          : [],
      ),
    );
    actions.set(row.id, ["slot"]);
  }
  // The layout instances around each page: a Router layout row whose component is a template
  // instance's owned declaration renders every page under it (its `props.children`). Each element
  // of a page's component, the instance that owns that component, and every candidate inside one
  // of those, is inside the layout instances of the page's chain, outermost last.
  const layouts = new Map<string, string[]>();
  {
    const instanceOfComponent = (path: string, name: string) =>
      owned.find((row) => row.path === path && row.name === name)?.instance;
    const layoutInstance = (row: (typeof semantic.routes)[number]): string | undefined => {
      if (row.componentName === null) return undefined;
      const binding = semantic.modules
        .find((module) => module.path === row.coverage.path)
        ?.imports.find((entry) => entry.local === row.componentName);
      if (binding === undefined) return instanceOfComponent(row.coverage.path, row.componentName);
      return binding.target.kind === "project"
        ? instanceOfComponent(binding.target.target, binding.imported)
        : undefined;
    };
    const withinOf = (key: string): readonly string[] =>
      key.startsWith("i:")
        ? [...new Set((mounts.get(key) ?? []).flatMap(enclosing))]
        : enclosing(elements[Number(key.slice(1))]!);
    const keys = [
      ...instances.map((row) => row.id),
      ...elements.map((candidate) => elementKeys.get(candidate)!),
    ];
    for (const page of routePagesV1(semantic).pages) {
      if (page.component === undefined) continue;
      const shells = page.chain
        .slice(0, -1)
        .flatMap((row) => layoutInstance(row) ?? [])
        .reverse();
      if (shells.length === 0) continue;
      const { path, name } = page.component;
      const own = new Set([
        ...elements.flatMap((candidate) =>
          candidate.kind === "jsx-site" &&
          candidate.component?.path === path &&
          candidate.component.name === name
            ? [elementKeys.get(candidate)!]
            : [],
        ),
        ...(instanceOfComponent(path, name) === undefined
          ? []
          : [instanceOfComponent(path, name)!]),
      ]);
      for (const key of keys)
        if (own.has(key) || withinOf(key).some((holder) => own.has(holder)))
          layouts.set(key, [...new Set([...(layouts.get(key) ?? []), ...shells])]);
    }
  }
  const byKey = new Map<string, SourceCandidateV1>();
  const elementFacts = new Map<string, SourceElementFactsV1>();
  const table: Record<string, SlotsElement> = {};
  const moduleAt = new Map(semantic.modules.map((module) => [module.path, module]));
  const resolution = resolutionCacheV1();
  for (const candidate of elements) {
    const key = elementKeys.get(candidate)!;
    byKey.set(key, candidate);
    kinds.set(key, "element");
    const shown = shownText(candidate);
    if (shown !== undefined) names.set(key, shown);
    if (candidate.kind === "jsx-site" && candidate.tag !== undefined) {
      const site = rowOf.get(siteKey(candidate));
      const catalog = elementCatalogComponentV1(moduleAt, site, resolution);
      const holders = enclosing(candidate);
      table[key] = {
        tag: candidate.tag,
        ...(shown === undefined ? {} : { name: shown }),
        ...(candidate.component === undefined ? {} : { component: candidate.component.name }),
        ...(catalog === undefined ? {} : { catalog }),
        ...(holders.length === 0 ? {} : { within: holders }),
        ...(layouts.has(key) ? { layouts: layouts.get(key)! } : {}),
      };
    }
    within.set(key, enclosing(candidate));
    const row = rowOf.get(siteKey(candidate))!;
    const read = session.elementFacts({
      kind: "node",
      path: row.coverage.path,
      id: row.row.contentId,
      occurrence: row.row.occurrencePath.map((step) => step.index),
    });
    if (read.kind !== "element") throw new Error(`${project.id} ${key}: ${JSON.stringify(read)}`);
    actions.set(key, elementActions(read.facts));
    elementFacts.set(key, read.facts);
  }
  return {
    kinds,
    within,
    layouts,
    shows,
    actions,
    names,
    labels,
    elements: byKey,
    table,
    elementFacts,
  };
}

/** A request whose spans give the label a new text and no setting a number. */
const PROBE_SPANS = buildClassifierSpanPool('say "Example text"');
/** Capabilities whose refusal depends on their arguments (which part, which hue, which way): always offered. */
const ARGUMENT_REFUSALS: ReadonlySet<SlotsAction> = new Set(["color", "size", "visibility"]);

/**
 * The capabilities whose planner accepts the element's facts whatever the arguments: a label
 * where it shows a text, a setting it has, a remove or a move where it sits among an element's
 * children and is no list item. Each is planned with its arguments decided as their first stated
 * option; one the planner refuses (`unsupported`) is not an action of the element.
 */
function elementActions(facts: SourceElementFactsV1): SlotsAction[] {
  return SLOTS_ELEMENT_ACTIONS.filter((id) => {
    if (ARGUMENT_REFUSALS.has(id)) return true;
    const capability = ELEMENT_EDIT_CAPABILITIES.find((row) => row.id === id)!;
    const book = new QuestionBook();
    const asked = capability.ask(book, PROBE_SPANS, EDIT_ONE_TARGET);
    const read = asked.read({
      choice(question) {
        const entry = book.entries.get(question)?.question;
        if (entry?.type !== "choice") return undefined;
        const keys = Object.keys(entry.criteria);
        return {
          pick: keys.find((option) => option !== EDIT_NONE && option !== "other") ?? keys[0]!,
        };
      },
      noul: () => "yes",
    });
    return (
      read.kind !== "settled" ||
      read.plan(facts, STATIC_SESSION_CATALOG_VALUES_V1).kind !== "unsupported"
    );
  });
}

type Answer =
  | { readonly type: "noul"; readonly noul: number }
  | {
      readonly type: "choice";
      readonly choice: string;
      readonly confidence: number;
      readonly probabilities: Record<string, number>;
    };

/**
 * The setting probe's yes answers: the probe's two things, hiding for each but `setting`, and a
 * setting change of `setting` alone. Its setting question is answered "none", which ends the
 * request: a lone setting answered "none" is never dropped, so nothing is saved.
 */
export const settingProbeYes = (targets: readonly string[], setting: string): ReadonlySet<string> =>
  new Set([
    ...targets.flatMap((key) => [
      `edit-candidate-${key}`,
      ...(key === setting ? [] : [`${key}-edit-cap-visibility`]),
    ]),
    `${setting}-edit-cap-prop`,
  ]);

/**
 * The capture's answers: `edit`, `nothing` or `none` for a Choice, else its first option (a
 * target's argument its first stated value, a setting question "none"); the count `count`; the
 * page question `page` when given; every Noul no but `edit-several` (unless `single`), the scope
 * nodes `scope` matches and the candidates in `yes`.
 */
export function captureClient(
  scope: RegExp | null,
  yes: ReadonlySet<string> = new Set(),
  count = "one",
  single?: { readonly page: string },
): { readonly client: ClassifierClient; readonly requests: ClassifierRequest[] } {
  const requests: ClassifierRequest[] = [];
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(init!.body as string) as {
      questions: Record<string, { type: string; criteria?: Record<string, unknown> }>;
    };
    const answers: Record<string, Answer> = {};
    for (const [id, question] of Object.entries(body.questions)) {
      if (question.type !== "choice") {
        const noul =
          (id === "edit-several" && single === undefined) ||
          (scope !== null && id.startsWith("scope:") && scope.test(id)) ||
          yes.has(id)
            ? 1
            : 0;
        answers[id] = { type: "noul", noul };
        continue;
      }
      const keys = Object.keys(question.criteria!);
      // A target's argument (`<key>-edit-...`) takes its first stated value, so its plan settles;
      // its setting question (the setting probe's) "none", so the turn ends with nothing saved.
      const key =
        id === "edit-count"
          ? count
          : id === EDIT_PAGE_ID && single !== undefined
            ? single.page
            : id.endsWith("-edit-prop-value")
              ? "none"
              : /^[^-]+-edit-/u.test(id)
                ? (keys.find((option) => option !== "none" && option !== "other") ?? keys[0]!)
                : (["edit", "nothing", "none"].find((option) => keys.includes(option)) ?? keys[0]!);
      answers[id] = {
        type: "choice",
        choice: key,
        confidence: 1,
        probabilities: Object.fromEntries(keys.map((option) => [option, option === key ? 1 : 0])),
      };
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
  const inner = createClassifierClient({
    selection: apiKeySelection("capture"),
    fetch,
    egressAvailable: true,
  });
  return {
    requests,
    client: {
      configuration: inner.configuration,
      async ask(request) {
        requests.push({
          purpose: request.purpose,
          state: request.state,
          questions: request.questions,
        });
        return inner.ask(request);
      },
    },
  };
}

/** One chat turn of `message` on `project`, its classifier asking `client`. */
export async function runSlotsTurn(
  project: SlotsProject,
  client: ClassifierClient,
  message: string,
) {
  return project.controller(client).run({
    target: { kind: "project" },
    mode: "chat",
    route: "classifier-only",
    sessionId: "classifier-slots-ab",
    message,
    conversation: { entries: [], omitted: 0 },
    pending: null,
    signal: new AbortController().signal,
  });
}

const recorded = (request: ClassifierRequest): SlotsRecordedRequest => ({
  purpose: request.purpose,
  ids: Object.keys(request.questions),
  sha256: slotsRequestHash(request),
});

/** The first candidate round's requests: from its first request through the one that asks the count. */
function candidateRound(requests: readonly ClassifierRequest[]): readonly ClassifierRequest[] {
  const start = requests.findIndex((request) => request.purpose.startsWith(CANDIDATE_PURPOSE));
  if (start < 0) throw new Error("the controller asked no candidate round");
  const end = requests.findIndex(
    (request, index) => index >= start && Object.hasOwn(request.questions, "edit-count"),
  );
  if (end < 0) throw new Error("the candidate round asked no count");
  return requests.slice(start, end + 1);
}

/** The page question's "none": a page not listed, or no page. */
const PAGE_NONE = "none";
const isRound = (request: ClassifierRequest): boolean =>
  request.purpose === ROUND_PURPOSE || request.purpose.startsWith(`${ROUND_PURPOSE}-`);

/**
 * The single path of `message` (`edit-several` no): the edit round, then per page answer the tiers
 * the controller walks with every target question answered "none" (`controller.ts`, the tier order
 * after "The page answer wins over the on-page tier"): a named page's own tier when its source is
 * complete, else the scoped tier (the round's first), then the project-wide question, which the
 * round asked when it is the first tier. Any request but a tier's question fails the capture.
 */
async function singleOf(
  project: SlotsProject,
  fixture: SlotsFixtureId,
  message: string,
): Promise<{ readonly facts: SlotsSingleFacts; readonly raw: readonly ClassifierRequest[] }> {
  const run = async (page: string) => {
    const capture = captureClient(SLOTS_SCOPE[fixture], new Set(), "one", { page });
    const outcome = await runSlotsTurn(project, capture.client, message);
    const at = capture.requests.findIndex((request) =>
      Object.hasOwn(request.questions, "edit-several"),
    );
    return { after: capture.requests.slice(at + 1), outcome };
  };
  const first = await run(PAGE_NONE);
  const count = first.after.findIndex((request) => !isRound(request));
  const roundRequests = first.after.slice(0, count < 0 ? first.after.length : count);
  if (roundRequests.length === 0) {
    // The first tier's target question fits no request alone: the turn refuses before asking.
    if (first.after.length === 0 && first.outcome.summary.includes("(over-budget)"))
      return {
        facts: { round: [], requests: [], branches: { [PAGE_NONE]: { tiers: [], end: "unfit" } } },
        raw: [],
      };
    throw new Error(
      `${message}: the single path asked no edit round (${first.after.map((request) => request.purpose).join(", ")}; ${first.outcome.summary})`,
    );
  }
  const round = roundRequests.flatMap((request) => Object.entries(request.questions));
  const tier = round.find(([id]) => EDIT_TARGET_TIER_IDS.includes(id))?.[0];
  if (tier === undefined) throw new Error(`${message}: the edit round asks no target question`);
  const page = round.find(([id]) => id === EDIT_PAGE_ID)?.[1];
  const pages = page?.type === "choice" ? Object.keys(page.criteria) : [PAGE_NONE];
  const hashes = roundRequests.map((request) => slotsRequestHash(request));
  const branches: Record<string, SlotsSingleFacts["branches"][string]> = {};
  const raw: ClassifierRequest[] = [...first.after];
  for (const answer of pages) {
    const branch = answer === PAGE_NONE ? first : await run(answer);
    if (branch !== first) raw.push(...branch.after);
    if (
      branch.after
        .slice(0, roundRequests.length)
        .some((request, index) => slotsRequestHash(request) !== hashes[index])
    )
      throw new Error(`${message}: the edit round differs under page answer ${answer}`);
    const after = branch.after.slice(roundRequests.length);
    // A "none" over a partial project-wide shortlist asks the component question: not modelled.
    const fallback = after.findIndex((request) =>
      Object.hasOwn(request.questions, EDIT_TARGET_COMPONENT_ID),
    );
    const asked = (fallback < 0 ? after : after.slice(0, fallback)).map((request) => {
      const ids = Object.keys(request.questions);
      if (ids.length !== 1 || !EDIT_TARGET_TIER_IDS.includes(ids[0]!))
        throw new Error(`${message}: page ${answer} asks ${ids.join(", ")} after the round`);
      return {
        id: ids[0]!,
        asked: { question: request.questions[ids[0]!]!, request: recorded(request) },
      };
    });
    const own = asked.find((row) => row.id === EDIT_TARGET_PAGE_ID);
    const wide = asked.find((row) => row.id === EDIT_TARGET_ID);
    if (asked.length !== Number(own !== undefined) + Number(wide !== undefined))
      throw new Error(`${message}: page ${answer} asks a tier twice`);
    const tiers: SlotsSingleTier[] = [
      ...(own !== undefined ? [own] : tier === EDIT_TARGET_ID ? [] : [{ id: tier }]),
      ...(wide !== undefined ? [wide] : tier === EDIT_TARGET_ID ? [{ id: tier }] : []),
    ];
    const summary = branch.outcome.summary;
    const end =
      fallback >= 0
        ? ("component" as const)
        : summary.includes("(no-target)")
          ? ("none" as const)
          : summary.includes("(over-budget)") && wide === undefined && tier !== EDIT_TARGET_ID
            ? ("unfit" as const)
            : undefined;
    if (end === undefined) throw new Error(`${message}: page ${answer} ends ${summary}`);
    branches[answer] = { tiers, end };
  }
  return {
    facts: {
      round,
      requests: roundRequests.map(recorded),
      ...(page === undefined ? {} : { page: EDIT_PAGE_ID }),
      branches,
    },
    raw,
  };
}

/** The round's candidates as it asked them, with the inventory's facts for each key. */
function candidatesOf(
  round: readonly ClassifierRequest[],
  inventory: Inventory,
  fixture: SlotsFixtureId,
): SlotsCandidate[] {
  const asked = round.flatMap((request) =>
    Object.entries(request.questions).filter(([id]) => id.startsWith("edit-candidate-")),
  );
  return asked.map(([id, question]: [string, ClassifierQuestion]) => {
    const key = id.slice("edit-candidate-".length);
    const kind = inventory.kinds.get(key);
    if (kind === undefined)
      throw new Error(`${fixture}: the controller asked about ${key}, which the inventory lacks`);
    const text = question.instructions;
    if (kind === "collection") {
      if (!text.startsWith(ASKS) || !text.endsWith("?"))
        throw new Error(`${fixture} ${key}: unexpected collection question ${text}`);
      const description = text.slice(ASKS.length, -1);
      return {
        key,
        kind,
        label: inventory.labels.get(key)!,
        name: inventory.names.get(key)!,
        thing: description,
        description,
        asks: text,
        within: inventory.within.get(key)!,
        actions: inventory.actions.get(key)!,
      };
    }
    const at = text.indexOf(THING);
    if (at < 0) throw new Error(`${fixture} ${key}: no description in ${text}`);
    const description = text.slice(at + THING.length);
    let thing: string;
    let label: string;
    if (kind === "element") {
      const element = inventory.elements.get(key)!;
      const written = `, written as:\n${element.excerpt}`;
      if (!description.startsWith("the element ") || !description.endsWith(written))
        throw new Error(
          `${fixture} ${key}: the inventory's element is not the one asked: ${description}`,
        );
      thing = description.slice(0, -written.length);
      label = thing.slice("the element ".length);
    } else {
      label = inventory.labels.get(key)!;
      thing = `the template instance ${label}`;
      if (!description.startsWith(thing))
        throw new Error(
          `${fixture} ${key}: the inventory's instance is not the one asked: ${description}`,
        );
    }
    const name = inventory.names.get(key);
    return {
      key,
      kind,
      label,
      ...(name === undefined ? {} : { name }),
      thing,
      description,
      within: inventory.within.get(key)!,
      ...(inventory.layouts.has(key) ? { layouts: inventory.layouts.get(key)! } : {}),
      ...(kind === "instance" ? { shows: inventory.shows.get(key)! } : {}),
      actions: inventory.actions.get(key)!,
    };
  });
}

/** The round's element candidates in the project-wide tier's order for `message`. */
function wordOrder(
  message: string,
  candidates: readonly SlotsCandidate[],
  inventory: Inventory,
): string[] {
  const elements = candidates.flatMap((candidate) =>
    candidate.kind === "element" ? [inventory.elements.get(candidate.key)!] : [],
  );
  const keyOf = new Map([...inventory.elements].map(([key, element]) => [element, key]));
  const packed = orderAndPackCandidates({
    description: message,
    candidates: elements,
    key: (candidate) => keyOf.get(candidate)!,
    budget: {
      limits: {
        maxChoiceOptions: Number.MAX_SAFE_INTEGER,
        maxStateAndQuestionTokens: Number.MAX_SAFE_INTEGER,
        maxRequestTokens: Number.MAX_SAFE_INTEGER,
      },
      state: {},
      id: EDIT_TARGET_ID,
      question: { type: "choice", instructions: "", criteria: {} },
    },
  });
  if (packed.rest.length > 0) throw new Error("the word-match order left candidates out");
  return packed.options.map((option) => option.key);
}

export interface SlotsCapture {
  readonly facts: SlotsFacts;
  readonly elementFacts: SlotsElementFactsFile;
  /** Every request each run sent, for the raw record outside the tree. */
  readonly raw: Readonly<Record<string, readonly ClassifierRequest[]>>;
}

/** Runs the capture over every case of `corpus`; fixtures are opened one at a time. */
export async function captureSlotsFacts(
  corpus: readonly SlotsCase[],
  onCase?: (id: string) => void,
): Promise<SlotsCapture> {
  const fixtures = {} as Record<SlotsFixtureId, SlotsFixtureFacts>;
  const cases: Record<string, SlotsCaseFacts> = {};
  const raw: Record<string, readonly ClassifierRequest[]> = {};
  const elementFacts: Partial<
    Record<SlotsFixtureId, SlotsElementFactsFile["fixtures"]["ui-demo"]>
  > = {};
  for (const fixture of SLOTS_FIXTURES) {
    const rows = corpus.filter((row) => row.fixture === fixture);
    if (rows.length === 0) continue;
    const project = await openSlotsProject(fixture);
    try {
      const inventory = await inventoryOf(project);
      let candidates: SlotsCandidate[] | undefined;
      let scope: string[] = [];
      for (const row of rows) {
        const capture = captureClient(SLOTS_SCOPE[fixture]);
        await runSlotsTurn(project, capture.client, row.request);
        raw[row.id] = capture.requests;
        const asking = capture.requests.filter((request) =>
          Object.hasOwn(request.questions, "edit-several"),
        );
        if (asking.length !== 1)
          throw new Error(`${row.id}: ${asking.length} requests ask edit-several`);
        const severalRequest = asking[0]!;
        scope = Object.keys(severalRequest.questions).filter(
          (id) => id.startsWith("scope:") && SLOTS_SCOPE[fixture]?.test(id) === true,
        );
        const round = candidateRound(capture.requests);
        if (JSON.stringify(severalRequest.state) !== JSON.stringify(round[0]!.state))
          throw new Error(
            `${row.id}: the edit-several request's state is not the candidate round's`,
          );
        const asked = candidatesOf(round, inventory, fixture);
        if (candidates === undefined) candidates = asked;
        else if (JSON.stringify(candidates) !== JSON.stringify(asked))
          throw new Error(`${row.id}: the candidate round differs from ${rows[0]!.id}'s`);
        const state = round[0]!.state;
        if (round.some((request) => JSON.stringify(request.state) !== JSON.stringify(state)))
          throw new Error(`${row.id}: the candidate round's requests carry different states`);
        const single = await singleOf(project, fixture, row.request);
        raw[`single:${row.id}`] = single.raw;
        cases[row.id] = {
          fixture,
          request: row.request,
          state,
          several: severalRequest.questions,
          order: wordOrder(row.request, asked, inventory),
          requests: round.map(recorded),
          single: single.facts,
        };
        onCase?.(row.id);
      }
      // One capability round: the probe's two things answered yes, and a count of two.
      const probe = SLOTS_CAPABILITY_PROBES[fixture];
      const probeCase = rows.find((row) => row.id === probe.case);
      if (probeCase === undefined)
        throw new Error(`${fixture}: the probe case ${probe.case} is not in the corpus`);
      const keys = probe.things.map((pattern) => {
        const found = candidates!.filter((candidate) => pattern.test(candidate.description));
        if (found.length !== 1)
          throw new Error(`${fixture}: ${String(pattern)} names ${found.length} candidates`);
        return found[0]!.key;
      });
      const targets = candidates!
        .map((candidate) => candidate.key)
        .filter((key) => keys.includes(key));
      // The element facts of every candidate with a setting, and the setting probe
      // (`settingProbeYes`), which saves nothing, so the capability probe below sees the same
      // source.
      const settled = candidates!.filter(
        (candidate) => candidate.kind === "element" && candidate.actions.includes("prop"),
      );
      const setting = targets.find((key) => settled.some((candidate) => candidate.key === key));
      let settingProbe: NonNullable<SlotsElementFactsFile["fixtures"]["ui-demo"]>["probe"];
      if (setting !== undefined) {
        const again = captureClient(SLOTS_SCOPE[fixture], settingProbeYes(keys, setting), "two");
        const outcome = await runSlotsTurn(project, again.client, probeCase.request);
        if (outcome.next.kind === "done")
          throw new Error(`${fixture}: the setting probe saved: ${outcome.summary}`);
        raw[`setting-probe:${fixture}`] = again.requests;
        const follow = again.requests.filter((request) => request.purpose === ELEMENT_PURPOSE);
        if (follow.length === 0)
          throw new Error(`${fixture}: the setting probe asked no follow-up request`);
        settingProbe = { case: probe.case, target: setting, requests: follow.map(recorded) };
      }
      const capture = captureClient(
        SLOTS_SCOPE[fixture],
        // Each target answers yes to hiding, so its plan settles and the next target's round is asked.
        new Set(keys.flatMap((key) => [`edit-candidate-${key}`, `${key}-edit-cap-visibility`])),
        "two",
      );
      const probeOutcome = await runSlotsTurn(project, capture.client, probeCase.request);
      if (probeOutcome.next.kind !== "done")
        throw new Error(`${fixture}: the probe did not save: ${probeOutcome.summary}`);
      raw[`probe:${fixture}`] = capture.requests;
      const rounds = capture.requests.filter((request) =>
        request.purpose.startsWith(ROUND_PURPOSE),
      );
      if (rounds.length === 0) throw new Error(`${fixture}: the probe asked no capability round`);
      const roundState = rounds[0]!.state as { readonly changes?: readonly string[] };
      if (!Array.isArray(roundState.changes))
        throw new Error(`${fixture}: the capability round's state lists no changes`);
      const valued = rounds.find((request) => Object.hasOwn(request.questions, VALUE_MEMBER));
      elementFacts[fixture] = {
        elements: Object.fromEntries(
          settled.map((candidate) => [
            candidate.key,
            {
              excerpt: inventory.elements.get(candidate.key)!.excerpt,
              facts: inventory.elementFacts.get(candidate.key)!,
            },
          ]),
        ),
        ...(settingProbe === undefined ? {} : { probe: settingProbe }),
      };
      fixtures[fixture] = {
        scope,
        elements: inventory.table,
        candidates: candidates!,
        changes: roundState.changes,
        ...(valued === undefined ? {} : { value: valued.questions[VALUE_MEMBER]! }),
        probe: {
          case: probe.case,
          targets: targets as unknown as readonly [string, string],
          requests: rounds.map(recorded),
        },
      };
    } finally {
      await project.close();
    }
  }
  return {
    facts: { format: SLOTS_FACTS_FORMAT, fixtures, cases },
    elementFacts: { format: SLOTS_ELEMENT_FACTS_FORMAT, fixtures: elementFacts },
    raw,
  };
}
