import { expect, test, vi } from "vitest";
import type { NfCollectionFieldV1 } from "@karst/nf-transform/nf-operations";
import {
  authoredSiteRefKey,
  authoredSiteRoster,
  resolveAuthoredSiteAddress,
  type AuthoredSiteAddress,
} from "@karst/atlas";
import {
  acceptedSourceAuthorImportableMembership,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import type {
  SourceTargetBasisV1,
  SourceTargetNfEditV1,
  SourceTargetResultV1,
} from "@karst/authoring-surface/source-target-contract";
import { createSourceFactsV1 } from "@karst/authoring-surface/source-facts";
import type { ApplicationUnlinkedReasonV1 } from "@karst/authoring-surface/application-projection-contract";
import type {
  SourceTargetToolHostV1,
  SourceTargetToolObservationV1,
} from "@karst/authoring-surface/source-target-tools";
import { deriveAuthenticatedAuthoredSiteRows } from "../../authoring/src/authored-site-occurrences.js";
import {
  createClassifierClient,
  CLASSIFIER_CONFIGURATION,
  CLASSIFIER_MODELS,
  estimateClassifierTokens,
  packClassifierRequests,
  type ClassifierAnswer,
  type ClassifierConfiguration,
} from "@karst/classifier/client";
import { apiKeySelection } from "./helpers/api-key-selection.js";
import {
  APPLICATION_OVERVIEW_MAX_BYTES,
  boundedTrace,
  checkClassifierFormValue,
  createClassifierController,
  handoffNext,
  unlinkedPagesText,
} from "@karst/classifier/controller";
import {
  ownHelmClassifierPendingV2,
  ownHelmClassifierTraceV1,
  type ClassifierAnswerV1,
  type ClassifierFormV1,
  type JsonValue,
} from "@karst/chat/protocol";
import {
  CLASSIFIER_TIE_RULE,
  editFocusGroups,
  editFocusQuestion,
  readEditFocus,
  readEditTargets,
  REQUEST_KINDS,
  type EditFocusCandidate,
} from "@karst/classifier/rounds";
import type {
  ClassifierTurnInput,
  ClassifierTurnOutcome,
  ClassifierTurnPageV1,
} from "@karst/classifier/turn";
import {
  classifierRoleGroupsV1,
  classifierUncoveredRolesV1,
  templateRolesV1,
  type ClassifierCatalogSlot,
  type ClassifierRole,
  type ClassifierTemplateRef,
} from "@karst/classifier/construction-pool";
import type { CatalogOwnedDeclarationV1 } from "../src/catalog-instance.js";
import type {
  CollectionFieldPlacesResultV1,
  CollectionSlotPlaceV1,
  CollectionV1,
} from "../src/collection-places.js";
import {
  sourceDeclarationFactsV1,
  sourceElementFactsV1,
  sourceEntryComponentV1,
  sourceRenderScopesV1,
} from "../src/source-element-edit.js";
import type { SourceEditCheckV1 } from "../src/program-template-fill.js";
import { declarationCandidatesV1 } from "@karst/classifier/target-candidates";
import { classifierWordRivals } from "@karst/classifier/word-rivals";
import { sourceCandidatesV1 } from "@karst/authoring-surface/source-candidates";
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import { deriveApplicationProjectionV1 } from "../src/application-projection.js";
import { applicationProjectionCollectionsV1 } from "../src/application-projection-inputs.js";
import { FIXTURE_CATALOG_RECORDS, instanceMarker } from "./catalog-record-fixture.js";
import { classifierHost, crossedClassifierMembers } from "./helpers/classifier-catalog.js";

const target = { kind: "project" } as const;
/** A pick question's options. */
const optionsOf = (asked: ClassifierTurnOutcome) => {
  const form = asked.pending!.form;
  if (form.kind !== "pick") throw new Error(`a ${form.kind} form has no options`);
  return form.options;
};
const basis: Extract<SourceTargetBasisV1, { kind: "project" }> = {
  kind: "project",
  snapshot: {
    revision: 3,
    accepted: {
      acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
      acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
    },
    head: {
      sessionId: "templates",
      walEpoch: "epoch",
      seq: 0,
      projectId: `npr2_b3:${"c".repeat(32)}`,
    },
    derivationContextId: `dc1_b3:${"d".repeat(32)}`,
  },
};
/** A scripted catalog's collection reads for a project that has no collection. */
const NO_COLLECTIONS = {
  collections: async (): Promise<readonly CollectionV1[]> => [],
  collectionFieldPlaces: async () => ({ kind: "places" as const, places: [], derived: [] }),
};
const input: ClassifierTurnInput = {
  target,
  mode: "chat",
  route: "classifier-only",
  sessionId: "development",
  message: "Add a banner on the dashboard page",
  conversation: { entries: [], omitted: 0 },
  pending: null,
  signal: new AbortController().signal,
};

/** The semantic facts of `harness`'s files, derived once per file set: they depend only on `ambiguous`. */
const harnessSemantics = new Map<
  string,
  Promise<NonNullable<SourceTargetToolObservationV1["semantic"]>>
>();
const harnessFacts = (files: readonly { path: string; source: string }[], ambiguous: boolean) => {
  const key = `${ambiguous}:${files.length}`;
  if (!harnessSemantics.has(key))
    harnessSemantics.set(
      key,
      (async () => {
        const norm = await normalizeProjectSourcesForDerive(files, {
          catalogRecords: FIXTURE_CATALOG_RECORDS,
          authorImportableMembership: acceptedSourceAuthorImportableMembership(),
          nodeBuiltinImports: "admitted",
        });
        return createSourceFactsV1({
          roster: authoredSiteRoster({
            revision: 1,
            head: basis.snapshot.head,
            rows: deriveAuthenticatedAuthoredSiteRows(norm),
          }),
          norm,
        });
      })(),
    );
  return harnessSemantics.get(key)!;
};

async function harness(
  dirty = false,
  noneFits = false,
  collection = false,
  ambiguous = false,
  page = false,
  resolverFailure = false,
  placedInstance?: "owned" | "refused",
) {
  const files = [
    {
      path: "src/app.tsx",
      source: "export function App() { return <main><h1>Dashboard</h1></main>; }",
    },
  ];
  // A placed instance's module: its root and a member are module-scope components of the roster.
  if (placedInstance !== undefined)
    files.push({
      path: "src/hero.tsx",
      source:
        "function HeroBody() { return <section>Hero</section>; }\nexport function Hero() { return <HeroBody />; }",
    });
  if (ambiguous)
    files.push({
      path: "src/Settings.tsx",
      source: "export function Settings() { return <main>Settings</main>; }",
    });
  const semantic = await harnessFacts(files, ambiguous);
  const observed: SourceTargetToolObservationV1 = {
    target,
    basis,
    draftBasis: basis,
    draft: { generation: 0, dirty, invalidated: false },
    files,
    acceptedFiles: files,
    semantic,
  };
  const mutate = vi.fn<SourceTargetToolHostV1["mutate"]>(
    async (): Promise<SourceTargetResultV1> => ({
      revision: 1,
      target,
      basis,
      savedBasis: basis,
      status: "saved",
      draft: observed.draft,
      diagnostics: [],
      templates: [{ instance: "i:banner", name: "Banner", covered: true, declared: [] }],
    }),
  );
  const host: SourceTargetToolHostV1 = {
    observe: async () => observed,
    mutate,
    recover: async () => null,
  };
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    const body = JSON.parse(init!.body as string);
    const answers = Object.fromEntries(
      Object.entries(body.questions).map(([id, raw]) => {
        const question = raw as { type: string; criteria?: Record<string, string> };
        if (question.type === "noul") return [id, { type: "noul", noul: 1 }];
        const criteria = question.criteria!;
        if (id === "target" && ambiguous)
          return [
            id,
            {
              type: "choice",
              choice: "c1",
              confidence: 0.4,
              probabilities: { c1: 0.4, c2: 0.35, none: 0.25 },
            },
          ];
        const key =
          id === "target"
            ? noneFits
              ? "none"
              : "c1"
            : "new" in criteria
              ? "new"
              : "nothing" in criteria
                ? "nothing"
                : "none" in criteria
                  ? "none"
                  : Object.keys(criteria)[0]!;
        return [
          id,
          {
            type: "choice",
            choice: key,
            confidence: 1,
            probabilities: Object.fromEntries(
              Object.keys(criteria).map((candidate) => [candidate, candidate === key ? 1 : 0]),
            ),
          },
        ];
      }),
    );
    return new Response(
      JSON.stringify({
        model: "jev-1.13.0",
        answers,
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
      { status: 200 },
    );
  });
  const catalog = vi.fn(async () => ({
    list: async () => [
      {
        template: { library: "Banner" },
        description: "A banner",
        slots: [],
        ...(collection ? { collection: { name: "banner" } } : {}),
        ...(page ? { page: { kind: "collection" as const } } : {}),
      },
    ],
    read: async () => [],
    expressionSlot: async () => undefined,
    ...NO_COLLECTIONS,
    ...(placedInstance === undefined
      ? {}
      : {
          ownedDeclarations: async () =>
            placedInstance === "refused"
              ? { refused: [{ code: "KST_PROGRAM_GENERATION_UNSAVED", message: "unreadable" }] }
              : [
                  { instance: "i:hero", path: "src/hero.tsx", name: "Hero", index: 0 },
                  { instance: "i:hero", path: "src/hero.tsx", name: "HeroBody", index: 1 },
                ],
        }),
  }));
  const controller = createClassifierController({
    catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
    host: () => classifierHost(host),
    catalog,
    spellCheck: async () => false,
    client: createClassifierClient({
      selection: apiKeySelection("test"),
      fetch,
      egressAvailable: true,
    }),
    ...(resolverFailure
      ? {
          resolveTarget: async () => {
            throw Object.assign(new Error("Narrow the target"), {
              code: "KST_RESOLVE_TARGET_TOO_MANY_OPTIONS",
              fault: "user",
              repair: { id: "narrow-resolve-target", params: { limit: 64, actual: 65 } },
            });
          },
        }
      : {}),
  });
  return { controller, fetch, catalog, mutate, observed };
}

test("project the classifier resolves the user's words against semantic facts and submits its component reference", async () => {
  const h = await harness();
  expect((await h.controller.run(input)).next).toEqual({ kind: "done" });
  expect(h.catalog.mock.calls[0]).toEqual([{ target, observed: h.observed }]);
  expect(h.mutate.mock.calls[0]).toEqual([
    target,
    expect.objectContaining({
      operation: "catalog-instance-create-set",
      templateFills: [
        {
          template: { library: "Banner" },
          fills: {},
          placement: {
            kind: "jsx",
            parent: { kind: "component", path: "src/app.tsx", name: "App" },
            placement: { kind: "last" },
          },
        },
      ],
    }),
  ]);
  expect(
    h.fetch.mock.calls.some(
      ([, init]) => JSON.parse(init!.body as string).questions.target !== undefined,
    ),
  ).toBe(true);
});

test("a placed instance's root and members are never offered as a component placement", async () => {
  const h = await harness(false, false, false, false, false, false, "owned");
  expect((await h.controller.run(input)).next).toEqual({ kind: "done" });
  const offered = h.fetch.mock.calls.flatMap(([, init]) => {
    const target = JSON.parse(init!.body as string).questions.target as
      | { readonly criteria: Record<string, string> }
      | undefined;
    return target === undefined ? [] : Object.values(target.criteria);
  });
  expect(offered.length).toBeGreaterThan(0);
  expect(offered.join("\n")).toContain("App");
  expect(offered.join("\n")).not.toMatch(/Hero/u);
  expect(h.mutate.mock.calls[0]![1].templateFills?.[0]).toMatchObject({
    placement: { parent: { path: "src/app.tsx", name: "App" } },
  });
});

test("a refused instance read ends a project placement with that refusal", async () => {
  const h = await harness(false, false, false, false, false, false, "refused");
  expect((await h.controller.run(input)).next).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_CONTROLLER_FAILED",
      message: expect.stringContaining("KST_PROGRAM_GENERATION_UNSAVED unreadable"),
    },
  });
  expect(h.mutate).not.toHaveBeenCalled();
});

test("a part that is not a page and fits no component refuses instead of saving a module nothing renders", async () => {
  const h = await harness(false, true);
  expect((await h.controller.run(input)).next).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
      message: expect.stringContaining(
        "(no-placement); Banner is not a page, and no page or component of the project fits it",
      ),
    },
  });
  expect(h.mutate).not.toHaveBeenCalled();
});

test("a dirty project draft refuses before catalog reads or questions and stays untouched", async () => {
  const h = await harness(true);
  const before = structuredClone(h.observed.files);
  expect((await h.controller.run(input)).next).toMatchObject({
    kind: "refused",
    diagnostic: { code: "KST_WORKING_DRAFT_PENDING" },
  });
  expect(h.fetch).not.toHaveBeenCalled();
  expect(h.catalog).not.toHaveBeenCalled();
  expect(h.mutate).not.toHaveBeenCalled();
  expect(h.observed.files).toEqual(before);
});

test("collection constructions always get a new module without a placement question", async () => {
  const h = await harness(false, false, true);
  expect((await h.controller.run(input)).next).toEqual({ kind: "done" });
  expect(
    (h.mutate.mock.calls[0]![1].templateFills?.[0] as { readonly placement?: unknown } | undefined)
      ?.placement,
  ).toEqual({ kind: "new-module", path: "src/server/banner.ts" });
  expect(
    h.fetch.mock.calls.some(
      ([, init]) => JSON.parse(init!.body as string).questions.target !== undefined,
    ),
  ).toBe(false);
});

test("a placement answer resumes its exact address without asking the classifier to rank sites again", async () => {
  const h = await harness(false, false, false, true);
  const first = await h.controller.run(input);
  expect(first.next).toEqual({ kind: "pending" });
  const chosen = optionsOf(first)[1]!;
  const result = await h.controller.run({
    ...input,
    message: chosen.label,
    pending: { turnId: "placement-turn", request: input.message, pending: first.pending! },
    answer: { turnId: "placement-turn", answer: { option: chosen.key } },
  });
  expect(result.next).toEqual({ kind: "done" });
  expect(
    (h.mutate.mock.calls[0]![1].templateFills?.[0] as { readonly placement?: unknown } | undefined)
      ?.placement,
  ).toEqual({
    kind: "jsx",
    parent: { kind: "component", path: "src/Settings.tsx", name: "Settings" },
    placement: { kind: "last" },
  });
  expect(
    h.fetch.mock.calls.filter(
      ([, init]) => JSON.parse(init!.body as string).questions.target !== undefined,
    ),
  ).toHaveLength(1);
});

test("page constructions create a route when no existing parent fits", async () => {
  const h = await harness(false, true, false, false, true);
  expect((await h.controller.run(input)).next).toEqual({ kind: "done" });
  expect(
    (h.mutate.mock.calls[0]![1].templateFills?.[0] as { readonly placement?: unknown } | undefined)
      ?.placement,
  ).toEqual({ kind: "route", path: "src/banner.tsx" });
});

test("placement preserves the resolver's coded refusal and saves nothing", async () => {
  const h = await harness(false, false, false, false, false, true);
  expect((await h.controller.run(input)).next).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_RESOLVE_TARGET_TOO_MANY_OPTIONS",
      repair: { id: "narrow-resolve-target", params: { limit: 64, actual: 65 } },
    },
  });
  expect(h.mutate).not.toHaveBeenCalled();
});

/**
 * A project classifier over a scripted catalog: templates without a collection, and the blueprints
 * MasterDetail and ListDetail over the given collections; every building block is asked for, and a
 * blueprint Choice picks ListDetail, or ties when `tie`.
 */
async function blueprintHarness(
  collections: { readonly MasterDetail: readonly string[]; readonly ListDetail: readonly string[] },
  tie = false,
) {
  const h = await harness();
  const blueprint = (name: "MasterDetail" | "ListDetail") => ({
    params: [
      {
        name: "collection",
        kind: "collection" as const,
        candidates: collections[name].map((value) => ({ value })),
      },
      {
        name: "titleField",
        kind: "field" as const,
        candidates: [{ value: "label", type: "string" }],
      },
      { name: "withRemove", kind: "toggle" as const, default: true },
    ],
    parts: [{ part: "main", template: "Selection", placement: "component" as const }],
    templates: ["Selection", "RecordList", ...(name === "ListDetail" ? ["RecordDetail"] : [])],
  });
  const catalog = vi.fn(async () => ({
    list: async () =>
      ["RecordList", "Selection", "RecordDetail", "Banner"].map((library) => ({
        template: { library },
        description: `A ${library}`,
        slots: [],
      })),
    read: async () => [],
    expressionSlot: async () => undefined,
    ...NO_COLLECTIONS,
    blueprints: async () => [
      { blueprint: "MasterDetail", description: "A list beside its detail." },
      { blueprint: "ListDetail", description: "A list over its detail." },
      { blueprint: "Starter", description: "A new collection with its pages." },
    ],
    // A blueprint that creates a collection without a `collection` parameter to name it is not offered.
    readBlueprint: async (name: string) =>
      name === "Starter"
        ? {
            params: [{ name: "fields", kind: "fields" as const }],
            parts: [{ part: "collection", template: "Collection", placement: "module" as const }],
            templates: ["Collection"],
          }
        : blueprint(name as "MasterDetail" | "ListDetail"),
  }));
  const questions: Record<
    string,
    { readonly instructions: string; readonly criteria?: Record<string, string> }
  >[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    const body = JSON.parse(init!.body as string);
    questions.push(body.questions);
    const answers = Object.fromEntries(
      Object.entries(body.questions).map(([id, raw]) => {
        const question = raw as { type: string; criteria?: Record<string, string> };
        if (question.type === "noul") return [id, { type: "noul", noul: 1 }];
        const criteria = question.criteria!;
        if (id.startsWith("blueprint:") && tie)
          return [
            id,
            {
              type: "choice",
              choice: Object.keys(criteria)[0],
              confidence: 0.5,
              probabilities: Object.fromEntries(
                Object.keys(criteria).map((option) => [option, 0.5]),
              ),
            },
          ];
        const key = id.startsWith("blueprint:")
          ? Object.keys(criteria).find((option) => criteria[option]!.startsWith("ListDetail"))!
          : id === "target"
            ? "c1"
            : "new" in criteria
              ? "new"
              : "nothing" in criteria
                ? "nothing"
                : "none" in criteria
                  ? "none"
                  : Object.keys(criteria)[0]!;
        return [
          id,
          {
            type: "choice",
            choice: key,
            confidence: 1,
            probabilities: Object.fromEntries(
              Object.keys(criteria).map((candidate) => [candidate, candidate === key ? 1 : 0]),
            ),
          },
        ];
      }),
    );
    return new Response(
      JSON.stringify({
        model: "jev-1.13.0",
        answers,
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
      { status: 200 },
    );
  });
  const controller = createClassifierController({
    catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
    host: () =>
      classifierHost({
        observe: async () => h.observed,
        mutate: h.mutate,
      }),
    catalog,
    spellCheck: async () => false,
    client: createClassifierClient({
      selection: apiKeySelection("test"),
      fetch,
      egressAvailable: true,
    }),
  });
  return { ...h, controller, asked: () => questions.flatMap((request) => Object.entries(request)) };
}
const at = {
  kind: "jsx",
  parent: { kind: "component", path: "src/app.tsx", name: "App" },
  placement: { kind: "last" },
};

test("two selected blueprints over one collection are one Choice; the chosen one drops the template constructions it builds and saves once", async () => {
  const h = await blueprintHarness({ MasterDetail: ["tasks"], ListDetail: ["tasks"] });
  const outcome = await h.controller.run({
    ...input,
    message: "a list of tasks with their details",
  });
  expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
  expect(
    (outcome.trace as { constructions: { label: string }[] }).constructions.map((row) => row.label),
  ).toEqual([
    "RecordList",
    "Selection",
    "RecordDetail",
    "Banner",
    "MasterDetail of tasks",
    "ListDetail of tasks",
  ]);
  // One Choice between the two blueprints, asked once; no other question chooses between constructions.
  expect(
    h
      .asked()
      .filter(([id]) => id.startsWith("blueprint:"))
      .map(([id, question]) => [id, Object.values(question.criteria!)]),
  ).toEqual([
    [
      "blueprint:tasks",
      [
        "MasterDetail of tasks (A list beside its detail.)",
        "ListDetail of tasks (A list over its detail.)",
      ],
    ],
  ]);
  // The template constructions the chosen blueprint builds (none has a collection here) are dropped,
  // the RecordList among them; the Banner it does not build stays. One create.
  expect(h.mutate).toHaveBeenCalledTimes(1);
  expect(h.mutate.mock.calls[0]![1]).toMatchObject({
    operation: "catalog-instance-create-set",
    templateFills: [
      { template: { library: "Banner" }, fills: {}, placement: at },
      {
        blueprint: "ListDetail",
        params: { collection: "tasks", titleField: "label" },
        placements: { main: at },
      },
    ],
  });
  expect(h.mutate.mock.calls[0]![1].templateFills).toHaveLength(2);
  // The review does not offer again what the preference removed: the losing blueprint and the covered templates.
  const next = h
    .asked()
    .find(([, question]) =>
      question.instructions.startsWith("What should be built or changed next"),
    )![1];
  expect(
    Object.values(next.criteria!).filter(
      (criterion) => !/^(Nothing|What is missing)/u.test(criterion),
    ),
  ).toEqual(["Banner (A Banner)", "ListDetail of tasks (A list over its detail.)"]);
});

test("a tied blueprint Choice asks the user and resumes without asking it again", async () => {
  const h = await blueprintHarness({ MasterDetail: ["tasks"], ListDetail: ["tasks"] }, true);
  const message = "a list of tasks with their details";
  const asked = await h.controller.run({ ...input, message });
  expect(asked.next, asked.summary).toEqual({ kind: "pending" });
  expect(asked.pending).toMatchObject({
    state: { kind: "tie", question: "blueprint:tasks" },
    form: {
      kind: "pick",
      options: [{ label: "MasterDetail of tasks" }, { label: "ListDetail of tasks" }],
    },
  });
  expect(h.mutate).not.toHaveBeenCalled();
  const before = h.asked().length;
  const option = optionsOf(asked).find((row) => row.label === "MasterDetail of tasks")!;
  const resumed = await h.controller.run({
    ...input,
    message: option.label,
    pending: { turnId: "classifier_tie", request: message, pending: asked.pending! },
    answer: { turnId: "classifier_tie", answer: { option: option.key } },
  });
  expect(resumed.next, resumed.summary).toEqual({ kind: "done" });
  expect(
    h
      .asked()
      .slice(before)
      .some(([id]) => id.startsWith("blueprint:")),
  ).toBe(false);
  // The chosen blueprint drops the templates whose roles it fills: MasterDetail's Selection is a
  // list and a record page, so RecordDetail goes too, though only ListDetail names it.
  expect(h.mutate.mock.calls[0]![1]).toMatchObject({
    templateFills: [
      { template: { library: "Banner" } },
      {
        blueprint: "MasterDetail",
        params: { collection: "tasks", titleField: "label" },
        placements: { main: at },
      },
    ],
  });
  expect(h.mutate.mock.calls[0]![1].templateFills).toHaveLength(2);
});

test("blueprints over different collections ask no Choice and are both built in one create set", async () => {
  const h = await blueprintHarness({ MasterDetail: ["tasks"], ListDetail: ["projects"] });
  const outcome = await h.controller.run({
    ...input,
    message: "tasks beside their detail, and projects over theirs",
  });
  expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
  expect(h.asked().some(([id]) => id.startsWith("blueprint:"))).toBe(false);
  expect(h.mutate).toHaveBeenCalledTimes(1);
  expect(h.mutate.mock.calls[0]![1]).toMatchObject({
    operation: "catalog-instance-create-set",
    templateFills: [
      { template: { library: "Banner" }, fills: {}, placement: at },
      {
        blueprint: "MasterDetail",
        params: { collection: "tasks", titleField: "label" },
        placements: { main: at },
      },
      {
        blueprint: "ListDetail",
        params: { collection: "projects", titleField: "label" },
        placements: { main: at },
      },
    ],
  });
  expect(h.mutate.mock.calls[0]![1].templateFills).toHaveLength(3);
});

/**
 * A project classifier over a scripted catalog of `templates`, `blueprints` (read by
 * `readBlueprint`) and `recipes`; every building block is asked for, and a Choice picks the option
 * whose criterion starts with `pick[id]`, else the first. The host drafts an `application-draft`.
 */
async function roleHarness(catalogOf: {
  readonly templates: readonly {
    readonly library: string;
    readonly collection?: { readonly nameSlot: string; readonly default?: string };
  }[];
  readonly blueprints?: readonly string[];
  readonly readBlueprint?: (name: string) => unknown;
  readonly recipes?: readonly unknown[];
  readonly pick?: Readonly<Record<string, string>>;
  /** A batch or fill set that creates a template instance is refused. */
  readonly refuseFills?: true;
}) {
  const h = await harness();
  const catalog = vi.fn(async () => ({
    list: async () =>
      catalogOf.templates.map(({ library, collection }) => ({
        template: { library },
        description: `A ${library}`,
        slots: [],
        ...(collection === undefined ? {} : { collection }),
      })),
    read: async () => [],
    expressionSlot: async () => undefined,
    ...NO_COLLECTIONS,
    blueprints: async () =>
      (catalogOf.blueprints ?? []).map((blueprint) => ({
        blueprint,
        description: `A ${blueprint}`,
      })),
    readBlueprint: async (name: string) => catalogOf.readBlueprint!(name) as never,
    recipes: async () => (catalogOf.recipes ?? []) as never,
  }));
  const questions: [
    string,
    { readonly instructions: string; readonly criteria?: Record<string, string> },
  ][] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    const body = JSON.parse(init!.body as string);
    const answers = Object.fromEntries(
      Object.entries(body.questions).map(([id, raw]) => {
        const question = raw as {
          type: string;
          instructions: string;
          criteria?: Record<string, string>;
        };
        questions.push([id, question]);
        if (question.type === "noul") return [id, { type: "noul", noul: 1 }];
        const criteria = question.criteria!;
        const wanted = catalogOf.pick?.[id];
        const key =
          wanted !== undefined
            ? Object.keys(criteria).find((option) => criteria[option]!.startsWith(wanted))!
            : id === "target"
              ? "c1"
              : "new" in criteria
                ? "new"
                : "nothing" in criteria
                  ? "nothing"
                  : "none" in criteria
                    ? "none"
                    : Object.keys(criteria)[0]!;
        return [
          id,
          {
            type: "choice",
            choice: key,
            confidence: 1,
            probabilities: Object.fromEntries(
              Object.keys(criteria).map((candidate) => [candidate, candidate === key ? 1 : 0]),
            ),
          },
        ];
      }),
    );
    return new Response(
      JSON.stringify({
        model: "jev-1.13.0",
        answers,
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
      { status: 200 },
    );
  });
  h.mutate.mockImplementation(async (_target, request): Promise<SourceTargetResultV1> => {
    const drafted = request.operation === "application-draft" || request.draftOnly === true;
    if (
      catalogOf.refuseFills === true &&
      (request.operation === "catalog-instance-create-set" ||
        (request.applicationWrite?.operations ?? []).some(
          (entry) => (entry as { kind: string }).kind === "instance.create",
        ))
    )
      return {
        revision: 1,
        target,
        basis,
        status: "refused",
        draft: { generation: 1, dirty: true, invalidated: false },
        diagnostics: [
          {
            code: "KST_TEMPLATE_PREPARATION_FAILED",
            fault: "user",
            message: "Template not found",
            repair: { id: "x", params: {} },
          },
        ],
      } as never;
    return {
      revision: 1,
      target,
      basis,
      status: drafted ? "drafted" : "saved",
      ...(drafted ? {} : { savedBasis: basis }),
      draft: drafted ? { generation: 1, dirty: true, invalidated: false } : h.observed.draft,
      diagnostics: [],
      // A recipe's expansion reports its modules and a page no navigation could link.
      ...(request.operation === "application-draft"
        ? {
            modules: [{ path: "src/tasks/tasks.ts", change: "created" as const }] as never,
            application: {
              entries: [
                {
                  index: 0,
                  outcome: "changed" as const,
                  expanded: {
                    list: {
                      outcome: "changed" as const,
                      unlinked: ["/tasks"],
                      unlinkedReason: {
                        "/tasks": { kind: "several" as const, modules: ["src/app.tsx"] },
                      },
                    },
                  },
                },
              ],
            },
          }
        : {}),
    };
  });
  const controller = createClassifierController({
    catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
    host: () =>
      classifierHost({
        observe: async () => h.observed,
        mutate: h.mutate,
      }),
    catalog,
    spellCheck: async () => false,
    client: createClassifierClient({
      selection: apiKeySelection("test"),
      fetch,
      egressAvailable: true,
    }),
  });
  return { ...h, controller, asked: () => questions };
}
const TASK_AREA = {
  recipe: "TaskArea",
  description: "A task area: a task collection with its pages.",
  roles: ["collection", "create form", "edit form", "list", "record page"],
  params: [
    { name: "area", kind: "area", default: "tasks" },
    { name: "withDueDate", kind: "toggle", default: false },
  ],
};
/** CRUD as the library records it: a new collection with its list page and a page per record. */
const crudBlueprint = () => ({
  params: [
    { name: "collection", kind: "collection" as const, candidates: [] },
    { name: "fields", kind: "fields" as const },
    { name: "withRemove", kind: "toggle" as const, default: true },
  ],
  parts: [
    { part: "main", template: "CollectionPage", placement: "route" as const },
    { part: "collection", template: "Collection", placement: "module" as const },
    { part: "record", template: "RecordPage", placement: "route" as const },
  ],
  templates: [
    "CollectionPage",
    "RecordList",
    "CreateRecordAction",
    "EditRecordAction",
    "Collection",
    "RecordPage",
    "RecordDetail",
  ],
});

test("a todo app asks one Choice between CRUD and TaskArea, drops the templates they cover, and drafts the recipe with no handoff", async () => {
  const h = await roleHarness({
    templates: [
      ...crudBlueprint().templates.map((library) =>
        library === "Collection" ? { library, collection: { nameSlot: "name" } } : { library },
      ),
      { library: "Tasks", collection: { nameSlot: "name", default: "task" } },
    ],
    blueprints: ["CRUD"],
    readBlueprint: crudBlueprint,
    recipes: [TASK_AREA],
    pick: { "blueprint:(new)": "TaskArea" },
  });
  const message = "build a simple todo app";
  const outcome = await h.controller.run({ ...input, message });
  // One Choice between the two constructions that create the collection; none between templates.
  const choices = h
    .asked()
    .filter(([id]) => id.startsWith("blueprint:") || id.startsWith("template:"));
  expect(choices.map(([id, question]) => [id, Object.values(question.criteria!)])).toEqual([
    [
      "blueprint:(new)",
      ["CRUD (A CRUD)", "TaskArea (A task area: a task collection with its pages.)"],
    ],
  ]);
  // The recipe expands into the working draft: nothing is created beside it, and the turn asks for
  // the draft's Accept instead of handing off.
  expect(outcome.next, outcome.summary).toEqual({ kind: "pending" });
  expect(h.mutate).toHaveBeenCalledTimes(1);
  expect(h.mutate.mock.calls[0]![1]).toMatchObject({
    operation: "application-draft",
    applicationWrite: { operations: [{ kind: "recipe.expand", recipe: "TaskArea" }] },
  });
  expect(h.mutate.mock.calls[0]![1].draftOnly).toBeUndefined();
  expect(outcome.summary).toContain(
    "No navigation links /tasks: several navigations (src/app.tsx)",
  );
  expect(outcome.pending).toMatchObject({
    question: "The result is in your working draft. Accept the draft now?",
    form: { kind: "pick", options: [{ label: "Accept draft" }, { label: "Keep editing" }] },
    state: { kind: "dirty-draft" },
  });
  // The Accept saves the draft.
  const accept = optionsOf(outcome).find((row) => row.label === "Accept draft")!;
  const accepted = await h.controller.run({
    ...input,
    message: accept.label,
    pending: { turnId: "classifier_todo", request: message, pending: outcome.pending! },
    answer: { turnId: "classifier_todo", answer: { option: accept.key } },
  });
  expect(accepted.next, accepted.summary).toEqual({ kind: "done" });
  expect(h.mutate.mock.calls[1]![1]).toMatchObject({ operation: "accept-draft" });
});

/** TaskArea once its task collection is named by a `collection` parameter (default `task`). */
const NAMED_TASK_AREA = {
  ...TASK_AREA,
  params: [...TASK_AREA.params, { name: "collection", kind: "collection", default: "task" }],
};
const choicesOf = (h: Awaited<ReturnType<typeof roleHarness>>) =>
  h
    .asked()
    .filter(([id]) => id.startsWith("blueprint:") || id.startsWith("template:"))
    .map(([id, question]) => [id, Object.values(question.criteria!)]);

test("two presets that create differently named collections are both built without a Choice", async () => {
  const h = await roleHarness({
    templates: [
      { library: "Tasks", collection: { nameSlot: "name", default: "task" } },
      { library: "Notes", collection: { nameSlot: "name", default: "note" } },
    ],
  });
  const outcome = await h.controller.run({ ...input, message: "tasks and notes" });
  expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
  expect(choicesOf(h)).toEqual([]);
  expect(h.mutate.mock.calls[0]![1]).toMatchObject({
    operation: "catalog-instance-create-set",
    templateFills: [{ template: { library: "Tasks" } }, { template: { library: "Notes" } }],
  });
});

test("a task area beside a notes preset builds both in one batch: the recipe expands, then the preset, one Accept", async () => {
  const h = await roleHarness({
    templates: [{ library: "Notes", collection: { nameSlot: "name", default: "note" } }],
    recipes: [NAMED_TASK_AREA],
  });
  const outcome = await h.controller.run({ ...input, message: "a task area and notes" });
  expect(outcome.next, outcome.summary).toEqual({ kind: "pending" });
  expect(choicesOf(h)).toEqual([]);
  expect(h.mutate).toHaveBeenCalledTimes(1);
  expect(h.mutate.mock.calls[0]![1]).toMatchObject({
    operation: "application-draft",
    applicationWrite: {
      operations: [
        { kind: "recipe.expand", recipe: "TaskArea" },
        { kind: "instance.create", template: { library: "Notes" } },
      ],
    },
  });
  expect(outcome.pending).toMatchObject({ state: { kind: "dirty-draft" } });
});

test("a refused create beside a recipe refuses the whole batch: nothing is written", async () => {
  const h = await roleHarness({
    templates: [{ library: "Notes", collection: { nameSlot: "name", default: "note" } }],
    recipes: [NAMED_TASK_AREA],
    refuseFills: true,
  });
  const outcome = await h.controller.run({ ...input, message: "a task area and notes" });
  expect(outcome.next).toMatchObject({
    kind: "refused",
    diagnostic: { code: "KST_TEMPLATE_PREPARATION_FAILED" },
  });
  expect(h.mutate.mock.calls.map(([, request]) => request.operation)).toEqual([
    "application-draft",
  ]);
});

test("a pick wins only the roles it shares: the option it does not conflict with is still built", async () => {
  const h = await roleHarness({
    templates: [{ library: "Selection" }, { library: "RecordList" }, { library: "RecordPage" }],
    pick: { "template:*": "RecordList" },
  });
  const outcome = await h.controller.run({ ...input, message: "a list and a record page" });
  expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
  // One Choice over the three (Selection conflicts with each); RecordList drops only Selection.
  expect(choicesOf(h)).toEqual([
    [
      "template:*",
      ["Selection (A Selection)", "RecordList (A RecordList)", "RecordPage (A RecordPage)"],
    ],
  ]);
  expect(h.mutate.mock.calls[0]![1]).toMatchObject({
    templateFills: [
      { template: { library: "RecordList" } },
      { template: { library: "RecordPage" } },
    ],
  });
  expect(h.mutate.mock.calls[0]![1].templateFills).toHaveLength(2);
});

test("a handoff packet names a written recipe's modules and the pages no navigation links", () => {
  const next = handoffNext({
    original: "a task area",
    interpretations: ["build TaskArea"],
    reason: "the review named a part",
    target,
    basis,
    draft: { dirty: true },
    wrote: true,
    written: {
      modules: ["src/tasks/tasks.ts"],
      unlinked: [{ path: "/tasks", reason: { kind: "text", modules: ["src/nav.tsx"] } }],
    },
  });
  expect(next.draftOnly).toBe(true);
  expect(next.prompt).toContain("Each names a catalog template, blueprint or recipe");
  expect(next.prompt).toContain("Its recipe expansion wrote src/tasks/tasks.ts.");
  expect(next.prompt).toContain(
    " No navigation links /tasks: its links sit in running text (src/nav.tsx); link them.",
  );
});

test("the chat names why no navigation links a page, one cause per kind, per path when they differ", () => {
  const one = (reason: ApplicationUnlinkedReasonV1) =>
    unlinkedPagesText([{ path: "/reports", reason }]);
  const m = ["src/m.tsx"];
  expect(one({ kind: "several", modules: ["src/app.tsx", "src/settings/tabs.tsx"] })).toBe(
    "No navigation links /reports: several navigations (src/app.tsx, src/settings/tabs.tsx)",
  );
  expect(one({ kind: "conditional", modules: m })).toBe(
    "No navigation links /reports: its links are shown conditionally (src/m.tsx)",
  );
  expect(one({ kind: "computed", modules: m })).toBe(
    "No navigation links /reports: its links are computed (src/m.tsx)",
  );
  expect(one({ kind: "text", modules: m })).toBe(
    "No navigation links /reports: its links sit in running text (src/m.tsx)",
  );
  expect(one({ kind: "menu", modules: m })).toBe(
    "No navigation links /reports: its layout menu can't be edited (src/m.tsx)",
  );
  expect(one({ kind: "none" })).toBe("No navigation links /reports: the app has no navigation");
  // One reason names the paths together; different reasons get a clause each.
  const text = { kind: "text", modules: m } as const;
  expect(
    unlinkedPagesText([
      { path: "/a", reason: text },
      { path: "/b", reason: { ...text, modules: [...m] } },
    ]),
  ).toBe("No navigation links /a, /b: its links sit in running text (src/m.tsx)");
  expect(
    unlinkedPagesText([
      { path: "/a", reason: text },
      { path: "/b", reason: { kind: "none" } },
    ]),
  ).toBe(
    "No navigation links /a: its links sit in running text (src/m.tsx); /b: the app has no navigation",
  );
});

test("a construction over no collection shares a Choice only with another over none", () => {
  const construction = (id: string, library: string, anchor?: string) =>
    ({
      id,
      template: { library },
      name: library,
      description: null,
      roles: templateRolesV1([library]),
      fixed: {},
      slots: [],
      ...(anchor === undefined ? {} : { anchor: { slot: "collection", value: anchor } }),
    }) as const;
  const tasks = construction("c0", "CreateRecordAction", "tasks");
  const projects = construction("c1", "CreateRecordAction", "projects");
  const form = construction("c2", "Form");
  const roles = (c: { readonly roles: readonly ClassifierRole[] }) => c.roles;
  expect(classifierRoleGroupsV1([tasks, form, projects], roles)).toEqual([]);
  expect(
    classifierRoleGroupsV1([tasks, construction("c3", "CreateRecordAction", "tasks")], roles),
  ).toHaveLength(1);
  // A blueprint over tasks still covers the Form.
  expect(
    classifierUncoveredRolesV1(form, [
      {
        ...construction("c4", "RecordList", "tasks"),
        blueprint: { name: "CRUD", templates: [], components: [] },
        roles: ["create form", "list"],
      },
    ]),
  ).toEqual([]);
});

test("a task list and a board coexist: list, board and calendar are roles of their own", () => {
  const construction = (id: string, library: string) =>
    ({
      id,
      template: { library },
      name: library,
      description: null,
      roles: templateRolesV1([library]),
      fixed: {},
      slots: [],
      anchor: { slot: "collection", value: "tasks" },
    }) as const;
  const list = construction("c0", "RecordList");
  const board = construction("c1", "RecordKanban");
  const calendar = construction("c2", "RecordCalendar");
  expect([list, board, calendar].map((c) => c.roles)).toEqual([["list"], ["board"], ["calendar"]]);
  const roles = (c: { readonly roles: readonly ClassifierRole[] }) => c.roles;
  // None shares a role, so no Choice drops one; two boards over tasks are one Choice.
  expect(classifierRoleGroupsV1([list, board, calendar], roles)).toEqual([]);
  expect(classifierRoleGroupsV1([list, board, construction("c3", "RecordKanban")], roles)).toEqual([
    [board, expect.objectContaining({ id: "c3" })],
  ]);
});

test("a template a blueprint covers in part stays, and only its uncovered role meets another template", async () => {
  const h = await roleHarness({
    templates: [{ library: "RecordList" }, { library: "Selection" }, { library: "RecordDetail" }],
    blueprints: ["ListOnly"],
    readBlueprint: () => ({
      params: [
        {
          name: "collection",
          kind: "collection" as const,
          candidates: [{ value: "tasks" }],
        },
      ],
      parts: [{ part: "main", template: "RecordList", placement: "component" as const }],
      templates: ["RecordList"],
    }),
  });
  const outcome = await h.controller.run({ ...input, message: "a list of tasks with a detail" });
  expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
  // RecordList is a list ListOnly builds: dropped. Selection is a list and a record page: its
  // record page still counts, so it and RecordDetail are one Choice; ListOnly asks none.
  const choices = h
    .asked()
    .filter(([id]) => id.startsWith("blueprint:") || id.startsWith("template:"));
  expect(choices.map(([id, question]) => [id, Object.values(question.criteria!)])).toEqual([
    ["template:*", ["Selection (A Selection)", "RecordDetail (A RecordDetail)"]],
  ]);
  expect(choices[0]![1].instructions).toContain("that each build the record page");
  expect(h.mutate).toHaveBeenCalledTimes(1);
  expect(h.mutate.mock.calls[0]![1]).toMatchObject({
    operation: "catalog-instance-create-set",
    templateFills: [{ template: { library: "Selection" } }, { blueprint: "ListOnly" }],
  });
  expect(h.mutate.mock.calls[0]![1].templateFills).toHaveLength(2);
});

const CRUD_DESCRIPTION =
  "A new collection with a list page that creates, edits and removes its records, and a page per record.";
/**
 * A project classifier over a scripted catalog with the generic `Collection` and the `CRUD`
 * blueprint; `existing` are the accepted collections. Without `starter` the
 * catalog offers no CRUD (as for a program target), so the generic Collection is offered; the classifier asks for it; "contacts" names the collection, name
 * and email are text fields, both toggles are yes, and the title field (absent when `titleParam` is
 * false) is left to the user. `script` overrides membership probabilities, says which pool fields are
 * typical and which field titles the records, can tie the leftover question, and lists `extra`
 * templates CRUD does not build.
 */
async function starterHarness(
  existing: readonly string[] = ["people"],
  starter = true,
  titleParam = true,
  script: {
    readonly members?: Readonly<Record<string, number>>;
    readonly typical?: readonly string[];
    readonly titleField?: string;
    readonly leftoverTie?: boolean;
    readonly extra?: readonly string[];
  } = {},
) {
  const h = await harness();
  const templates = ["Collection", "CollectionPage", "RecordList", "RecordPage", "RecordDetail"];
  const catalog = vi.fn(async () => ({
    list: async () =>
      [...templates, ...(script.extra ?? [])].map((library) => ({
        template: { library },
        description: `A ${library}`,
        slots: [],
        ...(library === "Collection"
          ? { collection: { nameSlot: "name", titleSlot: "title" } }
          : {}),
        ...(library === "CollectionPage" ? { page: { kind: "collection" as const } } : {}),
      })),
    read: async (template: ClassifierTemplateRef): Promise<readonly ClassifierCatalogSlot[]> =>
      !("library" in template) || template.library !== "Collection"
        ? []
        : [
            {
              id: "fields",
              kind: "literal",
              required: true,
              type: null,
              dependsOn: [],
              from: "collection-fields",
              candidates: existing.map((value) => ({ value })),
            },
          ],
    expressionSlot: async () => undefined,
    ...NO_COLLECTIONS,
    blueprints: async () => (starter ? [{ blueprint: "CRUD", description: CRUD_DESCRIPTION }] : []),
    readBlueprint: async () => ({
      params: [
        {
          name: "collection",
          kind: "collection" as const,
          candidates: existing.map((value) => ({ value })),
        },
        { name: "fields", kind: "fields" as const },
        ...(titleParam
          ? [
              {
                name: "titleField",
                kind: "field" as const,
                of: "collection",
                doc: "The field shown as each record's title.",
                kinds: ["text", "number", "date", "enum", "boolean"],
              },
            ]
          : []),
        {
          name: "withRemove",
          kind: "toggle" as const,
          default: true,
          doc: "Include the Remove row action.",
        },
        {
          name: "withRecordPage",
          kind: "toggle" as const,
          default: true,
          doc: "Include the record page.",
        },
      ],
      parts: [
        { part: "main", template: "CollectionPage", placement: "route" as const },
        { part: "collection", template: "Collection", placement: "module" as const },
        { part: "record", template: "RecordPage", placement: "route" as const },
      ],
      templates,
    }),
  }));
  const questions: { readonly instructions: string; readonly criteria?: Record<string, string> }[] =
    [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    const body = JSON.parse(init!.body as string);
    const answers = Object.fromEntries(
      Object.entries(body.questions).map(([id, raw]) => {
        const question = raw as {
          type: string;
          instructions: string;
          criteria?: Record<string, string>;
        };
        questions.push(question);
        const field = /does it ask for a field called "([^"]+)"/u.exec(question.instructions)?.[1];
        const member = /ask for this building block: (\w+)/u.exec(question.instructions)?.[1];
        if (question.type === "noul") {
          const typical = /give its records a field "(\w+)"/u.exec(question.instructions)?.[1];
          const yes =
            member !== undefined
              ? (script.members?.[member] ??
                Number(member === "Collection" || (starter && member === "CRUD")))
              : typical !== undefined
                ? Number(script.typical?.includes(typical) === true)
                : Number(field === "name" || field === "email");
          return [id, { type: "noul", noul: yes }];
        }
        const criteria = question.criteria!;
        const find = (criterion: string) =>
          Object.keys(criteria).find((key) => criteria[key] === criterion);
        const key = /names the kind of record the collection stores/u.test(question.instructions)
          ? (find('"contacts"') ?? find('"recipe"') ?? find('"habit"'))
          : /which kind of value/u.test(question.instructions)
            ? "text"
            : // A toggle defaulting to yes offers its default for yes.
              question.instructions.startsWith("If the request asks for CRUD: Include")
              ? (find("Yes") ?? find("Not asked for: keep the default (true)"))
              : // The title field is left to the user unless the script names it.
                /The field shown as each record's title/u.test(question.instructions)
                ? script.titleField === undefined
                  ? "missing"
                  : find(`the field ${script.titleField} (text)`)
                : "new" in criteria
                  ? "new"
                  : "nothing" in criteria
                    ? "nothing"
                    : "none" in criteria
                      ? "none"
                      : Object.keys(criteria)[0];
        // A tied leftover: nothing and the first two spans, none confident.
        const split =
          script.leftoverTie === true && key === "nothing"
            ? { nothing: 0.4, [Object.keys(criteria)[0]!]: 0.4, [Object.keys(criteria)[1]!]: 0.2 }
            : undefined;
        return [
          id,
          {
            type: "choice",
            choice: key,
            confidence: 1,
            probabilities: Object.fromEntries(
              Object.keys(criteria).map((candidate) => [
                candidate,
                split === undefined ? Number(candidate === key) : (split[candidate] ?? 0),
              ]),
            ),
          },
        ];
      }),
    );
    return new Response(
      JSON.stringify({
        model: "jev-1.13.0",
        answers,
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
      { status: 200 },
    );
  });
  const controller = createClassifierController({
    catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
    host: () =>
      classifierHost({
        observe: async () => h.observed,
        mutate: h.mutate,
      }),
    catalog,
    spellCheck: async () => false,
    client: createClassifierClient({
      selection: apiKeySelection("test"),
      fetch,
      egressAvailable: true,
    }),
  });
  const message = "a contacts CRM with name and email";
  type Outcome = Awaited<ReturnType<typeof controller.run>>;
  /** A button's label, or a form's value (the host checked it: it has no issues). */
  const answer = async (asked: Outcome, given: string | { readonly value: JsonValue }) => {
    const form = asked.pending!.form;
    let answer: ClassifierAnswerV1;
    if (typeof given !== "string") {
      expect(checkClassifierFormValue(asked.pending!, given.value)).toEqual([]);
      answer = given;
    } else
      answer =
        form.kind === "confirm"
          ? { confirm: given === form.approve }
          : { option: optionsOf(asked).find((row) => row.label === given)!.key };
    return controller.run({
      ...input,
      message: "Submitted the form",
      pending: { turnId: "classifier_crud", request: message, pending: asked.pending! },
      answer: { turnId: "classifier_crud", answer },
    });
  };
  /** The form's prefilled values, submitted unchanged. */
  const prefilled = (asked: Outcome) => {
    const form = asked.pending!.form;
    if (form.kind !== "input") throw new Error(`a ${form.kind} form has no values`);
    return { value: form.values };
  };
  /** The request, then the prefilled fields form and the title field name: the review. */
  const review = async (): Promise<Outcome> => {
    const named = await controller.run({ ...input, message });
    expect(named.next, named.summary).toEqual({ kind: "pending" });
    return answer(await answer(named, prefilled(named)), { value: { titleField: "name" } });
  };
  return { ...h, controller, questions, message, answer, prefilled, review };
}
/** The page parts; created parts come in expansion order, collection parts first, and a borrowed collection last. */
const CRUD_PARTS = [
  { part: "main", instance: "i:main", name: "ContactsCollectionPage", declared: [] },
  { part: "record", instance: "i:record", name: "ContactsRecordPage", declared: [] },
];
const savedWith = (parts: readonly unknown[]) => async (): Promise<SourceTargetResultV1> => ({
  revision: 1,
  target,
  basis,
  savedBasis: basis,
  status: "saved",
  draft: { generation: 0, dirty: false, invalidated: false },
  diagnostics: [],
  templates: [
    {
      covered: true,
      assembly: {
        id: "a:contacts",
        path: "src/Contacts.assembly.ts",
        blueprint: { name: "CRUD", version: `v:${"a".repeat(32)}` },
        params: {},
      },
      parts: parts as never,
    },
  ],
});

test("a starter request asks the fields form and its field parameters, and saves the collection and both pages in one blueprint create in three answers", async () => {
  const h = await starterHarness();
  h.mutate.mockImplementationOnce(
    savedWith([
      { part: "collection", instance: "i:collection", name: "Contacts", declared: [] },
      ...CRUD_PARTS,
    ]),
  );
  // The starter covers the generic Collection; the questions are led by its description.
  const named = await h.controller.run({ ...input, message: h.message });
  expect(named.next, named.summary).toEqual({ kind: "pending" });
  expect(named.pending).toMatchObject({
    question: "Name the new collection and its fields",
    form: {
      kind: "input",
      step: "fields",
      values: {
        name: "contacts",
        fields: [
          { name: "name", kind: "text" },
          { name: "email", kind: "text" },
        ],
      },
    },
    state: {
      kind: "collection",
      step: "fields",
      existing: ["people"],
      plan: {
        fields: [
          { name: "name", kind: "text" },
          { name: "email", kind: "text" },
        ],
        blueprint: {
          name: "CRUD",
          collection: "collection",
          fields: "fields",
          params: {},
          fieldParams: [
            {
              name: "titleField",
              doc: "The field shown as each record's title.",
              kinds: ["text", "number", "date", "enum", "boolean"],
            },
          ],
        },
      },
    },
  });
  expect(
    h.questions.find((question) =>
      /names the kind of record the collection stores/u.test(question.instructions),
    )!.instructions,
  ).toMatch(
    /^If the request asks for a new collection with a list page that creates, edits and removes its records, and a page per record: /u,
  );
  // No page, order or presentation question: the blueprint builds its own pages.
  expect(
    h.questions.some((question) =>
      /which page for it|Show the records|True sorts/u.test(question.instructions),
    ),
  ).toBe(false);
  // The classifier's layout leaves the title field open; the pages form asks it over the fields.
  const title = await h.answer(named, h.prefilled(named));
  // A blueprint's title is its titleField: its fields form has no title switch.
  expect(
    (named.pending!.form as Extract<ClassifierFormV1, { kind: "input" }>).definition.nodes.some(
      (node) => node.name === "title",
    ),
  ).toBe(false);
  expect(title.pending).toMatchObject({
    question: "Choose the fields CRUD uses",
    form: {
      kind: "input",
      step: "pages",
      values: {},
      labels: [
        { path: "titleField", label: "titleField: The field shown as each record's title." },
      ],
    },
    state: { step: "pages", plan: { name: "contacts", fieldsDone: true, layoutAsked: true } },
  });
  expect(
    (title.pending!.form as Extract<ClassifierFormV1, { kind: "input" }>).definition.nodes[1],
  ).toMatchObject({ name: "titleField", options: ["name", "email"] });
  expect(checkClassifierFormValue(title.pending!, {})).toEqual([
    {
      path: ["titleField"],
      expected:
        "one of the collection's fields of kind text, number, date, list of values or yes/no",
    },
  ]);
  const review = await h.answer(title, { value: { titleField: "name" } });
  expect(review.pending).toMatchObject({
    question: "Review the new collection contacts",
    form: {
      kind: "confirm",
      summary:
        "Build CRUD (A new collection with a list page that creates, edits and removes its records, " +
        "and a page per record) with the new collection contacts with name (text), email (text), and titleField name? They are saved together.",
    },
    state: { kind: "approval", operation: "collection-and-page" },
  });
  expect(h.mutate).not.toHaveBeenCalled();

  const saved = await h.answer(review, "Approve");
  expect(saved.next, saved.summary).toEqual({ kind: "done" });
  expect(saved.summary).toMatch(
    /^Created CRUD with the new collection contacts \(assembly a:contacts in src\/Contacts\.assembly\.ts: Contacts, ContactsCollectionPage, ContactsRecordPage\)\./u,
  );
  expect(h.mutate).toHaveBeenCalledTimes(1);
  expect(h.mutate.mock.calls[0]![1]).toMatchObject({
    operation: "catalog-instance-create-set",
    templateFills: [
      {
        blueprint: "CRUD",
        params: {
          collection: "contacts",
          fields: [
            { name: "name", type: "text" },
            { name: "email", type: "text" },
          ],
          titleField: "name",
        },
      },
    ],
  });
  // The toggles keep their defaults by omission.
  expect(
    (h.mutate.mock.calls[0]![1].templateFills![0] as { params: object }).params,
  ).not.toHaveProperty("withRemove");
  expect(h.mutate.mock.calls[0]![1].templateFills).toHaveLength(1);
});

test("a vague app request builds the starter without tie questions, opens the fields form with title and the typical fields, and skips a settled title field", async () => {
  // The live answers on "a simple recipe app": Collection and CRUD both tie.
  const h = await starterHarness(["people"], true, true, {
    members: { CRUD: 0.45 },
    typical: ["notes", "rating"],
    titleField: "title",
  });
  const named = await h.controller.run({ ...input, message: "a simple recipe app" });
  expect(named.next, named.summary).toEqual({ kind: "pending" });
  expect(named.pending).toMatchObject({
    question: "Name the new collection and its fields",
    form: {
      kind: "input",
      step: "fields",
      values: {
        name: "recipe",
        fields: [
          { name: "title", kind: "text" },
          { name: "notes", kind: "text" },
          { name: "rating", kind: "number" },
        ],
      },
    },
    state: { kind: "collection", plan: { blueprint: { name: "CRUD" } } },
  });
  // The layout settles titleField: the fields form leads to the review.
  const review = await h.answer(named, h.prefilled(named));
  expect(review.pending).toMatchObject({
    question: "Review the new collection recipe",
    form: { kind: "confirm" },
  });
  expect((review.pending!.form as { summary: string }).summary).toContain(
    "with the new collection recipe with title (text), notes (text), rating (number), and titleField title?",
  );
});

test("a tied blueprint hides the ties it covers while another question is open", async () => {
  const h = await starterHarness(["people"], true, true, {
    members: { CRUD: 0.45, RecordList: 0.5 },
    leftoverTie: true,
  });
  const asked = await h.controller.run({ ...input, message: "a simple recipe app" });
  expect(asked.next, asked.summary).toEqual({ kind: "pending" });
  expect(asked.pending).toMatchObject({ state: { kind: "tie" } });
  expect(
    (asked.trace as { problems: { label: string }[] }).problems.map((problem) => problem.label),
  ).toEqual(["uncovered part", "CRUD"]);
});

test("a tied CRUD that builds every yes is chosen and the ties beside it are dropped; the generic Collection is not offered beside it", async () => {
  // The live answers on "a simple habit tracker app", with RecordList for CreateRecordAction and Banner for Form.
  const h = await starterHarness(["people"], true, true, {
    members: { CRUD: 0.56, RecordList: 0.6, Banner: 0.47 },
    extra: ["Banner"],
  });
  const named = await h.controller.run({ ...input, message: "a simple habit tracker app" });
  expect(named.next, named.summary).toEqual({ kind: "pending" });
  expect(
    (named.trace as { constructions: { label: string }[] }).constructions.map((row) => row.label),
  ).not.toContain("Collection");
  expect(named.pending).toMatchObject({
    question: "Name the new collection and its fields",
    state: { kind: "collection", plan: { blueprint: { name: "CRUD" } } },
  });
});

test("a new collection beside a yes it does not build is refused, naming that part", async () => {
  const h = await starterHarness(["people"], true, true, {
    members: { CRUD: 0.8, Banner: 0.8 },
    extra: ["Banner"],
  });
  const refused = await h.controller.run({ ...input, message: "a simple habit tracker app" });
  expect(refused.next).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
      message: expect.stringContaining(
        "CRUD creates a new collection, which is saved on its own with its pages; ask for Banner once it exists",
      ),
    },
  });
});

test("a starter without field parameters skips the layout and the pages form: the fields form leads to the review", async () => {
  const h = await starterHarness(["people"], true, false);
  const named = await h.controller.run({ ...input, message: h.message });
  expect(named.pending).toMatchObject({
    form: { kind: "input", step: "fields" },
    state: { plan: { blueprint: { fieldParams: [] } } },
  });
  const asked = h.questions.length;
  const review = await h.answer(named, h.prefilled(named));
  expect(review.pending).toMatchObject({
    question: "Review the new collection contacts",
    form: { kind: "confirm" },
  });
  // No layout request: there is nothing for the classifier to place.
  expect(h.questions).toHaveLength(asked);
});

test("a starter borrows an existing collection's name, re-asks the fields form once on KST_BLUEPRINT_COLLECTION_MISMATCH, and reports a borrowed one", async () => {
  const h = await starterHarness(["contacts"]);
  // A blueprint may borrow a compatible collection: its existing name is not refused at submit.
  const review = await h.review();
  expect((review.pending!.form as { summary: string }).summary).toContain(
    ") over the existing collection contacts, which must have name (text), email (text), and titleField name",
  );
  // A collection that does not fit refuses KST_BLUEPRINT_COLLECTION_MISMATCH: the fields form is asked again, with a note.
  h.mutate.mockImplementationOnce(
    async () =>
      ({
        revision: 1,
        target,
        basis,
        savedBasis: basis,
        status: "refused",
        draft: { generation: 0, dirty: false, invalidated: false },
        diagnostics: [
          {
            code: "KST_BLUEPRINT_COLLECTION_MISMATCH",
            fault: "user",
            message: "contacts lacks email",
            repair: {
              id: "fix-blueprint-collection",
              params: {
                blueprint: "CRUD",
                part: "collection",
                collection: "contacts",
                fields: ["email"],
              },
            },
          },
        ],
      }) as never,
  );
  const renamed = await h.answer(review, "Approve");
  expect(renamed.pending).toMatchObject({
    question: "Name the new collection and its fields",
    note: "contacts already exists; choose another name.",
    form: { kind: "input", step: "fields" },
    state: { kind: "collection", step: "fields", plan: { taken: "contacts", fieldsDone: false } },
  });
  expect(
    (
      (renamed.pending!.form as Extract<ClassifierFormV1, { kind: "input" }>).values as {
        name: string;
      }
    ).name,
  ).not.toBe("contacts");
  expect(
    checkClassifierFormValue(renamed.pending!, {
      name: "contacts",
      fields: [{ name: "name", kind: "text" }],
    }),
  ).toEqual([{ path: ["name"], expected: "a new name: contacts already exists" }]);
  // The same field names keep the title field: the next answer reaches the review.
  const renamedReview = await h.answer(renamed, {
    value: {
      name: "people",
      fields: [
        { name: "name", kind: "text" },
        { name: "email", kind: "text" },
      ],
    },
  });
  expect(renamedReview.pending).toMatchObject({
    form: { kind: "confirm" },
    state: { collection: { plan: { name: "people", taken: "contacts" } } },
  });
  // A fitting one is borrowed, and the summary says so.
  const again = await h.review();
  h.mutate.mockImplementationOnce(
    savedWith([
      CRUD_PARTS[0],
      CRUD_PARTS[1],
      { part: "collection", state: "borrowed", collection: "contacts" },
    ]),
  );
  const saved = await h.answer(again, "Approve");
  expect(saved.next, saved.summary).toEqual({ kind: "done" });
  expect(saved.summary).toMatch(
    /^Created CRUD over the existing collection contacts \(assembly a:contacts in src\/Contacts\.assembly\.ts: ContactsCollectionPage, ContactsRecordPage\)\./u,
  );
});

test("the generic Collection asks the collection's title in the fields form; the list page's title defaults to it and the save fills the preset's title", async () => {
  const h = await starterHarness(["people"], false);
  const named = await h.controller.run({ ...input, message: h.message });
  const fieldsForm = named.pending!.form as Extract<ClassifierFormV1, { kind: "input" }>;
  expect(fieldsForm.definition.nodes.find((node) => node.name === "title")).toMatchObject({
    kind: "boolean",
    parent: 3,
    required: false,
  });
  expect(named.pending).toMatchObject({ state: { plan: { titled: true } } });
  // Two titles, or a link as the title, are issues for the form.
  expect(
    checkClassifierFormValue(named.pending!, {
      name: "contacts",
      fields: [
        { name: "name", kind: "text", title: true },
        { name: "email", kind: "text", title: true },
      ],
    }),
  ).toEqual([
    { path: ["fields", 1, "title"], expected: "one title field: name is already the title" },
  ]);
  const pages = await h.answer(named, {
    value: {
      name: "contacts",
      fields: [
        { name: "name", kind: "text", title: true },
        { name: "email", kind: "text", title: false },
      ],
    },
  });
  // The classifier is not asked the list page's title field: the collection's title prefills it.
  expect(h.questions.some((question) => /each record's title/u.test(question.instructions))).toBe(
    false,
  );
  expect(pages.pending).toMatchObject({
    form: { kind: "input", step: "pages", values: { title: "name" } },
    state: { plan: { title: "name", titleField: "name" } },
  });
  const review = await h.answer(pages, {
    value: {
      page: "collection",
      presentation: "table",
      sort: "ascending",
      title: "name",
      detail: "email",
    },
  });
  expect((review.pending!.form as { summary: string }).summary).toMatch(
    /^Create the collection contacts with name \(text\), email \(text\), titled by name, and a list page /u,
  );
  h.mutate.mockImplementationOnce(savedWith([]));
  await h.answer(review, "Approve");
  expect(h.mutate.mock.calls[0]![1].templateFills?.[0]).toMatchObject({
    template: { library: "Collection" },
    fills: {
      name: { kind: "literal", value: "contacts" },
      title: { kind: "literal", value: "name" },
    },
  });
});

/**
 * A project classifier editing part `main` of a CRUD assembly over a scripted host and catalog: the
 * part's `titleField` slot is filled from the assembly's `titleField` parameter, which part `record`
 * also reads. The classifier picks the edit, the instance, `slot` (the part's slot, or the assembly's
 * parameter) and the field email. `refuse` is what the host answers a part update sent without
 * `override`; an assembly update and an overriding part update save. `chosen` has the classifier say the
 * request changes more than one thing and choose the template instances among the candidates, each
 * then asked under its own key: part `main` alone, or with `chosen.record` also part `record`
 * (`i:record`), whose slot answer that is. `chosen.apart` makes `i:record` part `main` of a second
 * assembly `a:people` instead, and `chosen.solo` lists first a template instance `i:solo` of no
 * assembly, whose slot answer that is. `chosen.tie` names template instances whose slot answer is a
 * tie between the slot and the parameter, and `chosen.valueTie` those whose value answer is a tie. `result` scripts a save's whole result before `refuse` is
 * read. A conflict question is a tie between keep and take. `restarted` is a new controller over
 * the same host.
 */
async function assemblyEditHarness(
  refuse: (
    request: Parameters<SourceTargetToolHostV1["mutate"]>[1],
  ) => SourceTargetResultV1["diagnostics"][number] | undefined,
  slot: RegExp = /^titleField \(/u,
  integrity: "clean" | "diverged" = "clean",
  chosen?: {
    readonly record?: RegExp;
    readonly apart?: true;
    readonly solo?: RegExp;
    readonly tie?: readonly string[];
    readonly valueTie?: readonly string[];
    readonly result?: (
      request: MutateRequest,
      call: number,
    ) => Partial<SourceTargetResultV1> | undefined;
  },
) {
  const h = await harness();
  const version = `v:${"a".repeat(32)}` as const;
  const backlink = { id: "a:contacts", part: "main" };
  const status = { integrity, item: "resolved", upgrade: "none" };
  const record = {
    id: "i:main",
    item: "library:CollectionPage",
    version,
    seal: `b3:${"b".repeat(32)}`,
    fills: { titleField: { kind: "field-path", path: ["name"] } },
  };
  /** The listed template instances: part `main`, and part `record` when it is a target too. */
  const listed = [
    ...(chosen?.solo === undefined
      ? []
      : [
          {
            id: "i:solo",
            item: "library:CollectionPage",
            name: "TeamsPage",
            path: "src/Teams.tsx",
            status,
            assembly: undefined,
          },
        ]),
    {
      id: record.id,
      item: record.item,
      name: "ContactsPage",
      path: "src/Contacts.tsx",
      status,
      assembly: backlink,
    },
    ...(chosen?.record === undefined
      ? []
      : [
          {
            id: "i:record",
            item: "library:RecordPage",
            name: "ContactPage",
            path: "src/Contact.tsx",
            status,
            assembly:
              chosen.apart === true
                ? { id: "a:people", part: "main" }
                : { ...backlink, part: "record" },
          },
        ]),
  ];
  const assembly = {
    id: "a:contacts",
    path: "src/Contacts.assembly.ts",
    blueprint: { name: "CRUD", version },
    params: { collection: "contacts", titleField: "name" },
    integrity: "clean",
    upgrade: "none",
    parts: {
      main: { state: "present", instance: "i:main" },
      record: { state: "present", instance: "i:record" },
    },
    borrowed: {},
  };
  const at = { basis, draftBasis: basis, draft: h.observed.draft };
  const saved = {
    revision: 1 as const,
    target,
    basis,
    savedBasis: basis,
    status: "saved" as const,
    draft: h.observed.draft,
    diagnostics: [],
  };
  const mutate = vi.fn<SourceTargetToolHostV1["mutate"]>(
    async (_, request): Promise<SourceTargetResultV1> => {
      const scripted = chosen?.result?.(request, mutate.mock.calls.length);
      if (scripted !== undefined) return { ...saved, ...scripted } as SourceTargetResultV1;
      const refused = refuse(request);
      if (refused !== undefined)
        return {
          revision: 1,
          target,
          basis,
          status: "refused",
          draft: h.observed.draft,
          diagnostics: [refused],
        };
      return request.operation === "catalog-instance-update"
        ? { ...saved, instance: request.instanceId! }
        : {
            ...saved,
            assembly: {
              id: request.assemblyId!,
              ...(request.assemblyPart === undefined ? {} : { part: request.assemblyPart }),
            },
          };
    },
  );
  const host: SourceTargetToolHostV1 = {
    observe: async () => h.observed,
    mutate,
    recover: async () => null,
    instances: async (_, request) => {
      if (request.query.kind === "list")
        return { ...at, result: { kind: "listed", instances: listed } as never };
      const {
        id,
        item,
        assembly: part,
        ...root
      } = listed.find((row) => request.query.kind === "read" && row.id === request.query.id)!;
      return {
        ...at,
        result: {
          kind: "read",
          instance: {
            record: { ...record, id, item },
            root: { name: root.name, path: root.path },
            members: [{ key: "root", use: 0, name: root.name, path: root.path }],
            status,
            assembly: part,
          },
        } as never,
      };
    },
    assemblies: async (_, request) => ({
      ...at,
      result: {
        kind: "assembly",
        assembly:
          request.query.kind !== "assembly-read" || request.query.id === assembly.id
            ? assembly
            : {
                ...assembly,
                id: "a:people",
                path: "src/People.assembly.ts",
                params: { collection: "people", titleField: "name" },
                parts: { main: { state: "present", instance: "i:record" } },
              },
      } as never,
    }),
  };
  const candidates = [
    { value: "name", type: "string" },
    { value: "email", type: "string" },
  ];
  const catalog = vi.fn(async () => ({
    list: async () => [
      {
        template: { library: "CollectionPage" },
        description: "A list page",
        slots: [{ id: "titleField", kind: "field-path", required: true }],
      },
    ],
    read: async (): Promise<readonly ClassifierCatalogSlot[]> => [
      {
        id: "titleField",
        kind: "field-path",
        required: true,
        type: null,
        dependsOn: [],
        doc: "The title field.",
        candidates,
      },
    ],
    expressionSlot: async () => undefined,
    ...NO_COLLECTIONS,
    readBlueprint: async () => ({
      params: [
        {
          name: "collection",
          kind: "collection" as const,
          candidates: [{ value: "contacts" }],
        },
        {
          name: "titleField",
          kind: "field" as const,
          of: "collection",
          doc: "The field shown as each record's title.",
          candidates,
        },
      ],
      parts: [
        { part: "main", template: "CollectionPage", placement: "route" as const },
        { part: "record", template: "RecordPage", placement: "route" as const },
      ],
      templates: ["CollectionPage", "RecordPage"],
    }),
  }));
  const questions: (readonly [
    string,
    { readonly instructions: string; readonly criteria?: Record<string, string> },
  ])[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    const body = JSON.parse(init!.body as string);
    const answers = Object.fromEntries(
      Object.entries(body.questions).map(([id, raw]) => {
        const question = raw as {
          type: string;
          instructions: string;
          criteria?: Record<string, string>;
        };
        questions.push([id, question]);
        if (question.type === "noul")
          return [
            id,
            {
              type: "noul",
              noul:
                chosen !== undefined && (id === "edit-several" || id.startsWith("edit-candidate-"))
                  ? 1
                  : 0,
            },
          ];
        const criteria = question.criteria!;
        const find = (pattern: RegExp) =>
          Object.keys(criteria).find((key) => pattern.test(criteria[key]!));
        if (id.includes("edit-conflict"))
          return [
            id,
            {
              type: "choice",
              choice: "keep",
              confidence: 0.5,
              probabilities: { keep: 0.5, take: 0.5 },
            },
          ];
        if (
          id.endsWith("-edit-slot") &&
          chosen?.tie?.some((instance) => id.startsWith(`${instance}-`)) === true
        ) {
          const tied = [find(/^titleField \(/u)!, find(/^parameter titleField of CRUD/u)!];
          const rest = Object.keys(criteria).length - tied.length;
          return [
            id,
            {
              type: "choice",
              choice: tied[0],
              confidence: 0.45,
              probabilities: Object.fromEntries(
                Object.keys(criteria).map((candidate) => [
                  candidate,
                  tied.includes(candidate) ? 0.45 : 0.1 / rest,
                ]),
              ),
            },
          ];
        }
        if (
          chosen?.valueTie?.some((instance) => id.startsWith(`${instance}-edit-value`)) === true
        ) {
          const tied = [
            find(/email/u)!,
            Object.keys(criteria).find((candidate) => candidate !== find(/email/u))!,
          ];
          const rest = Object.keys(criteria).length - tied.length;
          return [
            id,
            {
              type: "choice",
              choice: tied[0],
              confidence: 0.45,
              probabilities: Object.fromEntries(
                Object.keys(criteria).map((candidate) => [
                  candidate,
                  tied.includes(candidate) ? (rest === 0 ? 0.5 : 0.45) : 0.1 / rest,
                ]),
              ),
            },
          ];
        }
        const key =
          id === "edit-target"
            ? record.id
            : id === "edit-count"
              ? ["one", "two", "three"][listed.length - 1]
              : id.endsWith("edit-slot")
                ? find(
                    id.startsWith("i:record-")
                      ? chosen!.record!
                      : id.startsWith("i:solo-")
                        ? chosen!.solo!
                        : slot,
                  )
                : id.includes("edit-value")
                  ? find(/email/u)
                  : "edit" in criteria
                    ? "edit"
                    : "nothing" in criteria
                      ? "nothing"
                      : "none" in criteria
                        ? "none"
                        : Object.keys(criteria)[0];
        return [
          id,
          {
            type: "choice",
            choice: key,
            confidence: 1,
            probabilities: Object.fromEntries(
              Object.keys(criteria).map((candidate) => [candidate, candidate === key ? 1 : 0]),
            ),
          },
        ];
      }),
    );
    return new Response(
      JSON.stringify({
        model: "jev-1.13.0",
        answers,
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
      { status: 200 },
    );
  });
  const restarted = () =>
    createClassifierController({
      catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
      host: () => classifierHost(host),
      catalog,
      spellCheck: async () => false,
      client: createClassifierClient({
        selection: apiKeySelection("test"),
        fetch,
        egressAvailable: true,
      }),
    });
  const controller = restarted();
  const message = "show each contact's email as the title of the contacts page";
  const answer = (asked: ClassifierTurnOutcome, key: string, on = controller) =>
    on.run({
      ...input,
      message: optionsOf(asked).find((row) => row.key === key)!.label,
      pending: { turnId: "classifier_edit", request: message, pending: asked.pending! },
      answer: { turnId: "classifier_edit", answer: { option: key } },
    });
  /** A confirm form's Approve or Reject. */
  const confirm = (asked: ClassifierTurnOutcome, approve: boolean) =>
    controller.run({
      ...input,
      message: approve ? "Approve" : "Reject",
      pending: { turnId: "classifier_edit", request: message, pending: asked.pending! },
      answer: { turnId: "classifier_edit", answer: { confirm: approve } },
    });
  /** The form's Cancel, and a typed message while `asked` is the newest question. */
  const cancel = (asked: ClassifierTurnOutcome) =>
    controller.run({
      ...input,
      message: "Cancelled the question",
      pending: { turnId: "classifier_edit", request: message, pending: asked.pending! },
      answer: { turnId: "classifier_edit", answer: { cancel: true } },
    });
  const reply = (asked: ClassifierTurnOutcome, typed: string) =>
    controller.run({
      ...input,
      message: typed,
      pending: { turnId: "classifier_edit", request: message, pending: asked.pending! },
    });
  return {
    controller,
    restarted,
    mutate,
    fetch,
    questions,
    message,
    answer,
    confirm,
    cancel,
    reply,
    observed: h.observed,
    run: () => controller.run({ ...input, message }),
  };
}
const sharedSlot = (
  request: Parameters<SourceTargetToolHostV1["mutate"]>[1],
): SourceTargetResultV1["diagnostics"][number] | undefined =>
  request.operation !== "catalog-instance-update" || request.catalogChanges?.override === true
    ? undefined
    : sharedSlotRefusal("update-assembly-params", { params: ["titleField"] });
/** KST_ASSEMBLY_SHARED_PARAM_SLOT as the catalog-instance module refuses a part's edit of a shared slot; `named` are the repair's parameter lists. */
const sharedSlotRefusal = (
  id: "update-assembly-params" | "override-assembly-part",
  named: { readonly params?: readonly string[]; readonly unchangeable?: readonly string[] },
): SourceTargetResultV1["diagnostics"][number] => ({
  code: "KST_ASSEMBLY_SHARED_PARAM_SLOT",
  fault: "user",
  message:
    "Slot root/titleField of part main is filled from assembly a:contacts's parameter titleField, which part record also reads",
  repair: {
    id,
    params: {
      id: "a:contacts",
      ...named,
      instance: "i:main",
      part: "main",
      slots: ["root/titleField"],
      parts: ["record"],
      override: true,
    },
  },
});
const unshared =
  (refusal: SourceTargetResultV1["diagnostics"][number]) =>
  (request: Parameters<SourceTargetToolHostV1["mutate"]>[1]) =>
    request.operation !== "catalog-instance-update" || request.catalogChanges?.override === true
      ? undefined
      : refusal;
const email = { titleField: { kind: "field-path", path: ["email"] } };

test("a part's slot an assembly parameter feeds asks whole assembly or this part only: this part resends the edit with override (KST_ASSEMBLY_SHARED_PARAM_SLOT)", async () => {
  const h = await assemblyEditHarness(sharedSlot);
  const asked = await h.run();
  expect(asked.next, asked.summary).toEqual({ kind: "pending" });
  expect(asked.pending).toMatchObject({
    question:
      "Slot titleField of ContactsPage is filled from the assembly's parameter titleField, which part record also reads. " +
      "Change it for the whole assembly, or in this part only?",
    form: {
      kind: "pick",
      options: [
        { key: "assembly", label: "The whole assembly" },
        { key: "part", label: "Only this part" },
      ],
    },
    state: {
      format: 6,
      kind: "shared-slot",
      request: h.message,
      target: "i:main",
      assemblyParam: "p0",
    },
  });
  // The refused edit was the template instance's own update, without override; nothing was saved.
  expect(
    h.mutate.mock.calls.map(([, request]) => [
      request.operation,
      request.instanceId,
      request.assemblyId,
      request.catalogChanges,
    ]),
  ).toEqual([["catalog-instance-update", "i:main", undefined, { fills: email }]]);
  const sent = h.fetch.mock.calls.length;
  const part = await h.answer(asked, "part");
  expect(part.next, part.summary).toEqual({ kind: "done" });
  // The same edit, recorded as this part's override; the classifier is asked nothing again.
  expect(h.mutate.mock.calls[1]![1]).toMatchObject({
    operation: "catalog-instance-update",
    instanceId: "i:main",
    catalogChanges: { fills: email, override: true },
  });
  expect(h.mutate.mock.calls[1]![1].assemblyId).toBeUndefined();
  expect(h.mutate).toHaveBeenCalledTimes(2);
  expect(h.fetch.mock.calls).toHaveLength(sent);
  expect(part.summary).toMatch(/^Updated ContactsPage: /u);
});

test("the whole assembly re-runs the request as that parameter's edit and sends one assembly update (KST_ASSEMBLY_SHARED_PARAM_SLOT)", async () => {
  const h = await assemblyEditHarness(sharedSlot);
  const asked = await h.run();
  const before = h.questions.length;
  const whole = await h.answer(asked, "assembly");
  expect(whole.next, whole.summary).toEqual({ kind: "done" });
  // The assembly's own update by its id, with the parameter and no fills or override.
  expect(
    h.mutate.mock.calls.map(([, request]) => [
      request.operation,
      request.instanceId,
      request.assemblyId,
      request.catalogChanges,
    ]),
  ).toEqual([
    ["catalog-instance-update", "i:main", undefined, { fills: email }],
    ["catalog-assembly-update", undefined, "a:contacts", { params: { titleField: "email" } }],
  ]);
  expect(whole.summary).toBe("Updated assembly a:contacts: parameter titleField");
  // The instance and slot Choices are kept; the parameter's value and the review are asked anew.
  const again = h.questions.slice(before).map(([id]) => id);
  expect(again.some((id) => id === "edit-target" || id === "edit-slot")).toBe(false);
  expect(again.some((id) => id.startsWith("edit-value"))).toBe(true);
  expect(
    h.questions.slice(before).find(([id]) => id.startsWith("edit-value"))![1].instructions,
  ).toContain("The field shown as each record's title.");
});

test("a parameter picked first sends the assembly update and asks no shared-slot question", async () => {
  const h = await assemblyEditHarness(sharedSlot, /^parameter titleField of CRUD/u);
  const outcome = await h.run();
  expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
  expect(
    h.mutate.mock.calls.map(([, request]) => [
      request.operation,
      request.assemblyId,
      request.catalogChanges,
    ]),
  ).toEqual([["catalog-assembly-update", "a:contacts", { params: { titleField: "email" } }]]);
});

test("a template instance chosen among the candidates is asked under its own key, and the whole assembly resumes on those questions (KST_ASSEMBLY_SHARED_PARAM_SLOT)", async () => {
  const h = await assemblyEditHarness(sharedSlot, undefined, undefined, {});
  const asked = await h.run();
  expect(asked.pending).toMatchObject({
    state: { kind: "shared-slot", target: "i:main", assemblyParam: "p0", editTargets: ["i:main"] },
  });
  // Its slot and value questions carry its key and name it; the target question is not asked.
  const ids = h.questions.map(([id]) => id);
  expect(ids).not.toContain("edit-target");
  expect(ids.filter((id) => id.startsWith("i:main-"))).toEqual([
    "i:main-edit-slot",
    expect.stringMatching(/^i:main-edit-value-/u),
  ]);
  const named =
    "\nThis question is about one existing thing alone, whatever else the latest request names: answer what the request asks of this thing.\n" +
    "The thing: the template instance ContactsPage (library:CollectionPage) in src/Contacts.tsx";
  for (const [id, question] of h.questions)
    if (id.startsWith("i:main-"))
      expect(question.instructions.endsWith(named), question.instructions).toBe(true);
  expect(h.questions.find(([id]) => id === "i:main-edit-slot")![1].instructions).toBe(
    `Which slot of the template instance ContactsPage (library:CollectionPage) in src/Contacts.tsx does the latest request ask to change?${named}`,
  );
  // The whole assembly: the slot answer becomes the parameter, and its value and the review are asked anew.
  const before = h.questions.length;
  const whole = await h.answer(asked, "assembly");
  expect([whole.next, whole.summary]).toEqual([
    { kind: "done" },
    "Updated assembly a:contacts: parameter titleField",
  ]);
  expect(h.questions.slice(before).map(([id]) => id)).toEqual([
    expect.stringMatching(/^i:main-edit-value-/u),
    "review1-leftover",
    "review1-next",
  ]);
  expect(
    h.mutate.mock.calls.map(([, request]) => [
      request.operation,
      request.instanceId,
      request.assemblyId,
      request.catalogChanges,
    ]),
  ).toEqual([
    ["catalog-instance-update", "i:main", undefined, { fills: email }],
    ["catalog-assembly-update", undefined, "a:contacts", { params: { titleField: "email" } }],
  ]);
});

test("two targets changed through one assembly and an assembly beside its part leave the classifier before anything is submitted; hand edits are submitted, and a conflict with them leaves", async () => {
  const several = (detail: string) => ({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
      message: expect.stringContaining(detail),
      repair: { params: { reason: "several-targets" } },
    },
  });
  const PARAMETER = /^parameter titleField of CRUD/u,
    SLOT = /^titleField \(/u;
  for (const [name, main, record, integrity, detail] of [
    [
      "one assembly twice",
      PARAMETER,
      PARAMETER,
      "clean",
      "two of the things the request changes are changed through assembly a:contacts, which one request updates once; nothing was saved",
    ],
    [
      "an assembly and its part",
      PARAMETER,
      SLOT,
      "clean",
      "the request changes assembly a:contacts and also its part ContactPage (library:RecordPage) in src/Contact.tsx, which one request cannot do; nothing was saved",
    ],
    [
      "a part and its assembly",
      SLOT,
      PARAMETER,
      "clean",
      "the request changes assembly a:contacts and also its part ContactsPage (library:CollectionPage) in src/Contacts.tsx, which one request cannot do; nothing was saved",
    ],
  ] as const) {
    const h = await assemblyEditHarness(() => undefined, main, integrity, { record });
    const outcome = await h.run();
    expect(outcome.next, name).toMatchObject(several(detail));
    expect(outcome.pending, name).toBeUndefined();
    expect(h.mutate, name).not.toHaveBeenCalled();
  }
  // Two parts whose own slots change are two template instance updates, saved as one change set in the candidates' order.
  const h = await assemblyEditHarness(() => undefined, SLOT, "clean", { record: SLOT });
  const outcome = await h.run();
  expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
  expect(outcome.summary).toBe(
    "Changed ContactsPage (library:CollectionPage) in src/Contacts.tsx: titleField: email; ContactPage (library:RecordPage) in src/Contact.tsx: titleField: email",
  );
  expect(
    h.mutate.mock.calls.map(([, request]) => [
      request.operation,
      request.applicationWrite?.operations,
    ]),
  ).toEqual([
    [
      "application-write",
      [
        { kind: "instance.update", id: "i:main", changes: { fills: email } },
        { kind: "instance.update", id: "i:record", changes: { fills: email } },
      ],
    ],
  ]);
  // Each target's own questions, then one review of both, which also asks for a change nobody asked for.
  expect(h.questions.map(([id]) => id).filter((id) => /^(?:i:|review)/u.test(id))).toEqual([
    "i:main-edit-slot",
    expect.stringMatching(/^i:main-edit-value-/u),
    "i:record-edit-slot",
    expect.stringMatching(/^i:record-edit-value-/u),
    "review1-leftover",
    "review1-next",
    "review1-unasked",
  ]);
  // Hand edits need no repair first: the set is submitted and its updates merge with them. A merge
  // the save refuses needs a repair, which a change set cannot carry.
  const edited = await assemblyEditHarness(() => undefined, SLOT, "diverged", {
    record: SLOT,
    result: () =>
      ({
        status: "refused",
        savedBasis: undefined,
        diagnostics: [divergedRefusal("i:main")],
        application: { entries: [{ index: 0, outcome: "refused" }] },
      }) as never,
  });
  const conflicted = await edited.run();
  expect(conflicted.next).toMatchObject(
    several(
      "template instance ContactsPage (library:CollectionPage) in src/Contacts.tsx (i:main) has hand edits that change the same code as this update (slot titleField), " +
        "so it needs a repair, which a request that changes several things cannot carry; nothing was saved",
    ),
  );
  expect(conflicted.pending).toBeUndefined();
  expect(edited.mutate.mock.calls.map(([, request]) => request.operation)).toEqual([
    "application-write",
  ]);
});

/** KST_TEMPLATE_INSTANCE_DIVERGED as an update of instance `id` refuses a merge with its hand edits: one conflict at slot titleField. */
const divergedRefusal = (id: string) => ({
  code: "KST_TEMPLATE_INSTANCE_DIVERGED",
  fault: "user" as const,
  message: `Template instance ${id} has hand edits this update would overwrite`,
  repair: {
    id: "detach-catalog-instance",
    params: {
      id,
      replace: { kind: "replace", discardEdits: true },
      conflicts: [
        {
          member: "ContactsPage",
          path: "src/Contacts.tsx",
          slot: "titleField",
          reason: "both-changed",
          edit: "the title field",
          update: "the title field",
        },
      ],
    },
  },
});

test("a template instance among several is asked its own slot; an assembly update beside it leaves the classifier before that question", async () => {
  const PARAMETER = /^parameter titleField of CRUD/u,
    SLOT = /^titleField \(/u;
  const several = (detail: string) => ({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
      message: expect.stringContaining(detail),
      repair: { params: { reason: "several-targets" } },
    },
  });
  // Part record's slot is the user's to pick: the question names it, and its answer saves both parts' changes.
  const h = await assemblyEditHarness(() => undefined, SLOT, "clean", {
    record: SLOT,
    tie: ["i:record"],
  });
  const asked = await h.run();
  expect(asked.pending).toMatchObject({
    question:
      "Which did you mean for changed slot (ContactPage (library:RecordPage) in src/Contact.tsx)?",
    state: {
      format: 6,
      kind: "tie",
      question: "i:record-edit-slot",
      editTargets: ["i:main", "i:record"],
    },
  });
  expect(h.mutate).not.toHaveBeenCalled();
  const saved = await h.answer(
    asked,
    optionsOf(asked).find((option) => SLOT.test(option.label))!.key,
  );
  expect(saved.next, saved.summary).toEqual({ kind: "done" });
  expect(h.mutate.mock.calls.map(([, request]) => request.applicationWrite?.operations)).toEqual([
    [
      { kind: "instance.update", id: "i:main", changes: { fills: email } },
      { kind: "instance.update", id: "i:record", changes: { fills: email } },
    ],
  ]);
  // Part main settles as the assembly's parameter; part record's slot is still open, and either answer collides.
  for (const [name, slot, tie, part] of [
    [
      "the open part second",
      PARAMETER,
      "i:record",
      "ContactPage (library:RecordPage) in src/Contact.tsx",
    ],
    [
      "the open part first",
      SLOT,
      "i:main",
      "ContactsPage (library:CollectionPage) in src/Contacts.tsx",
    ],
  ] as const) {
    const open = await assemblyEditHarness(() => undefined, slot, "clean", {
      record: PARAMETER,
      tie: [tie],
    });
    const outcome = await open.run();
    expect(outcome.next, name).toMatchObject(
      several(
        `the request changes assembly a:contacts and also its part ${part}, which one request cannot do; nothing was saved`,
      ),
    );
    expect(outcome.pending, name).toBeUndefined();
    expect(open.mutate, name).not.toHaveBeenCalled();
  }
  // The reverse: part main is the assembly's parameter with its value still open, part record its own slot. No value undoes the collision.
  const valued = await assemblyEditHarness(() => undefined, PARAMETER, "clean", {
    record: SLOT,
    valueTie: ["i:main"],
  });
  const collided = await valued.run();
  expect(collided.next).toMatchObject(
    several(
      "the request changes assembly a:contacts and also its part ContactPage (library:RecordPage) in src/Contact.tsx, which one request cannot do; nothing was saved",
    ),
  );
  expect(collided.pending).toBeUndefined();
  // Two parameters of one assembly, one with its value open, are one assembly updated twice.
  const twice = await assemblyEditHarness(() => undefined, PARAMETER, "clean", {
    record: PARAMETER,
    valueTie: ["i:record"],
  });
  const doubled = await twice.run();
  expect(doubled.next).toMatchObject(
    several(
      "two of the things the request changes are changed through assembly a:contacts, which one request updates once; nothing was saved",
    ),
  );
  expect(doubled.pending).toBeUndefined();
  // Alone among the targets' assemblies, the open value is the user's question.
  const apart = await assemblyEditHarness(() => undefined, PARAMETER, "clean", {
    record: SLOT,
    apart: true,
    valueTie: ["i:main"],
  });
  expect((await apart.run()).pending).toMatchObject({
    question:
      "Which did you mean for parameter titleField (ContactsPage (library:CollectionPage) in src/Contacts.tsx)?",
    state: { kind: "tie", editTargets: ["i:main", "i:record"] },
  });
  for (const h of [valued, twice, apart]) expect(h.mutate).not.toHaveBeenCalled();
});

test("a shared slot refused on one entry of a change set is that part's question, and its answer resubmits the same set (KST_ASSEMBLY_SHARED_PARAM_SLOT)", async () => {
  const SLOT = /^titleField \(/u;
  type Entry = {
    readonly kind: string;
    readonly changes?: { readonly override?: true; readonly resolutions?: unknown };
  };
  const refuseFirst = (request: MutateRequest): Partial<SourceTargetResultV1> | undefined =>
    request.operation !== "application-write" ||
    (request.applicationWrite!.operations[0] as Entry).changes?.override === true
      ? undefined
      : ({
          status: "refused",
          savedBasis: undefined,
          diagnostics: [sharedSlotRefusal("update-assembly-params", { params: ["titleField"] })],
          application: { entries: [{ index: 0, outcome: "refused" }] },
        } as never);
  const h = await assemblyEditHarness(() => undefined, SLOT, "clean", {
    record: SLOT,
    result: refuseFirst,
  });
  const asked = await h.run();
  expect(asked.pending).toMatchObject({
    form: { kind: "pick", options: [{ key: "assembly" }, { key: "part" }] },
    state: {
      format: 6,
      kind: "shared-slot",
      target: "i:main",
      assemblyParam: "p0",
      editTargets: ["i:main", "i:record"],
    },
  });
  const sent = h.fetch.mock.calls.length;
  const part = await h.answer(asked, "part");
  expect(part.next, part.summary).toEqual({ kind: "done" });
  expect(h.fetch.mock.calls).toHaveLength(sent);
  expect(
    h.mutate.mock.calls.map(([, request]) => [
      request.operation,
      request.applicationWrite?.operations,
    ]),
  ).toEqual([
    [
      "application-write",
      [
        { kind: "instance.update", id: "i:main", changes: { fills: email } },
        { kind: "instance.update", id: "i:record", changes: { fills: email } },
      ],
    ],
    [
      "application-write",
      [
        { kind: "instance.update", id: "i:main", changes: { fills: email, override: true } },
        { kind: "instance.update", id: "i:record", changes: { fills: email } },
      ],
    ],
  ]);
  // The whole assembly makes it an assembly update beside the assembly's other part, which one request cannot do.
  const whole = await h.answer(asked, "assembly");
  expect(whole.next).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
      repair: { params: { reason: "several-targets" } },
      message: expect.stringContaining(
        "the request changes assembly a:contacts and also its part ContactPage (library:RecordPage) in src/Contact.tsx",
      ),
    },
  });
  expect(h.mutate).toHaveBeenCalledTimes(2);
});

test("two assemblies of a change set that each conflict are asked under their own target, across a restart, and each answer lands on its own assembly (KST_ASSEMBLY_OVERRIDE_CONFLICT)", async () => {
  const PARAMETER = /^parameter titleField of CRUD/u;
  type Entry = { readonly changes: { readonly resolutions?: Readonly<Record<string, string>> } };
  // The same part key and address in both assemblies: only the entry's index tells them apart.
  const conflict = (index: number): Partial<SourceTargetResultV1> =>
    ({
      status: "refused",
      savedBasis: undefined,
      application: { entries: [{ index, outcome: "refused" }] },
      diagnostics: [
        {
          code: "KST_ASSEMBLY_OVERRIDE_CONFLICT",
          fault: "user",
          message: "the part's title was edited",
          repair: {
            id: "resolve-assembly-conflicts",
            params: {
              part: "main",
              address: "list/rowActions[0]/variant",
              options: ["keep", "take"],
            },
          },
        },
      ],
    }) as never;
  const h = await assemblyEditHarness(() => undefined, PARAMETER, "clean", {
    solo: /^titleField \(/u,
    record: PARAMETER,
    apart: true,
    result: (request) => {
      if (request.operation !== "application-write") return undefined;
      const [, contacts, people] = request.applicationWrite!
        .operations as unknown as readonly Entry[];
      if (contacts!.changes.resolutions === undefined) return conflict(1);
      if (people!.changes.resolutions === undefined) return conflict(2);
      // The first entry is found as asked; the indexes are still the submitted ones.
      return {
        application: {
          entries: [
            { index: 0, outcome: "unchanged" },
            { index: 1, outcome: "changed" },
            { index: 2, outcome: "changed" },
          ],
        },
      } as never;
    },
  });
  const first = await h.run();
  expect(first.pending).toMatchObject({
    question: expect.stringContaining(
      "the conflict at main:list/rowActions[0]/variant (ContactsPage (library:CollectionPage) in src/Contacts.tsx)",
    ),
    form: { kind: "pick", options: [{ key: "keep" }, { key: "take" }] },
    state: {
      format: 6,
      kind: "tie",
      question: "i:main-edit-conflict-main:list/rowActions[0]/variant",
      editTargets: ["i:solo", "i:main", "i:record"],
    },
  });
  expect(
    h.questions.find(([id]) => id === "i:main-edit-conflict-main:list/rowActions[0]/variant")![1]
      .instructions,
  ).toContain(
    "The thing: the template instance ContactsPage (library:CollectionPage) in src/Contacts.tsx",
  );
  expect(h.mutate).toHaveBeenCalledTimes(1);
  // Keep in the first assembly: the same set goes again with that resolution, and the second assembly's conflict is asked.
  const second = await h.answer(first, "keep");
  expect(second.pending).toMatchObject({
    question: expect.stringContaining(
      "the conflict at main:list/rowActions[0]/variant (ContactPage (library:RecordPage) in src/Contact.tsx)",
    ),
    state: {
      kind: "tie",
      question: "i:record-edit-conflict-main:list/rowActions[0]/variant",
      decisions: { "i:main-edit-conflict-main:list/rowActions[0]/variant": "keep" },
    },
  });
  // A restart between the two answers: a new controller resumes from the record alone, and asks the classifier nothing.
  // The record as it is stored: the helm decoder keeps the question's id and the decisions' keys, whose addresses hold ":", "/" and "[0]".
  const stored = ownHelmClassifierPendingV2(JSON.parse(JSON.stringify(second.pending)));
  expect(stored).toEqual(JSON.parse(JSON.stringify(second.pending)));
  const sent = h.fetch.mock.calls.length;
  const saved = await h.answer(
    { ...second, pending: stored as NonNullable<ClassifierTurnOutcome["pending"]> },
    "take",
    h.restarted(),
  );
  expect(saved.next, saved.summary).toEqual({ kind: "done" });
  expect(h.fetch.mock.calls).toHaveLength(sent);
  expect(saved.summary).toBe(
    "Changed TeamsPage (library:CollectionPage) in src/Teams.tsx: titleField: email (already so); assembly a:contacts: titleField: email; assembly a:people: titleField: email",
  );
  const last = h.mutate.mock.calls.at(-1)![1];
  expect(last.applicationWrite?.operations).toEqual([
    { kind: "instance.update", id: "i:solo", changes: { fills: email } },
    {
      kind: "assembly.update",
      id: "a:contacts",
      changes: {
        params: { titleField: "email" },
        resolutions: { "main:list/rowActions[0]/variant": "keep" },
      },
    },
    {
      kind: "assembly.update",
      id: "a:people",
      changes: {
        params: { titleField: "email" },
        resolutions: { "main:list/rowActions[0]/variant": "take" },
      },
    },
  ]);
  // Every submission is the same ordered set, with the resolutions so far.
  expect(
    h.mutate.mock.calls.map(([, request]) =>
      (request.applicationWrite!.operations as unknown as readonly Entry[]).map(
        (entry) => entry.changes.resolutions?.["main:list/rowActions[0]/variant"] ?? null,
      ),
    ),
  ).toEqual([
    [null, null, null],
    [null, null, null],
    [null, "keep", null],
    [null, null, null],
    [null, "keep", null],
    [null, "keep", "take"],
  ]);
});

test("a missing assembly record asks which of the refusal's repairs to take (KST_ASSEMBLY_RECORD_MISSING)", async () => {
  const record = (
    repair: "replace-assembly-record" | "detach-assembly",
  ): SourceTargetResultV1["diagnostics"][number] => ({
    code: "KST_ASSEMBLY_RECORD_MISSING",
    fault: "user",
    message: "Assembly record a:contacts is missing",
    repair: { id: repair, params: { id: "a:contacts" } },
  });
  // A missing record: restore it or detach the assembly. The restore is the assembly's own replace repair.
  const edited = await assemblyEditHarness((request) =>
    request.operation === "catalog-instance-update" ? record("replace-assembly-record") : undefined,
  );
  const asked = await edited.run();
  expect(asked.next, asked.summary).toEqual({ kind: "pending" });
  expect(asked.pending).toMatchObject({
    question: expect.stringContaining("The record of assembly a:contacts is missing."),
    form: {
      kind: "pick",
      options: [
        { key: "replace", label: "Restore the last accepted record" },
        { key: "detach", label: "Detach the assembly and keep its parts" },
      ],
    },
    state: { format: 6, kind: "assembly-repair", id: "a:contacts", repairs: ["replace", "detach"] },
  });
  const sent = edited.fetch.mock.calls.length;
  const restored = await edited.answer(asked, "replace");
  expect(restored.next, restored.summary).toEqual({ kind: "done" });
  expect(restored.summary).toMatch(
    /^Restored the record of assembly a:contacts; its parts are unchanged\. Send the request again/u,
  );
  expect(edited.mutate.mock.calls[1]![1]).toMatchObject({
    operation: "catalog-assembly-update",
    assemblyId: "a:contacts",
    catalogChanges: { repair: { kind: "replace" } },
  });
  expect(edited.mutate.mock.calls[1]![1].instanceId).toBeUndefined();
  expect(edited.fetch.mock.calls).toHaveLength(sent);

  // A missing record accepted history cannot restore: the detach is the only repair, also after a refused restore.
  const missing = await assemblyEditHarness((request) =>
    request.operation === "catalog-instance-update"
      ? record("replace-assembly-record")
      : request.operation === "catalog-assembly-update"
        ? record("detach-assembly")
        : undefined,
  );
  const first = await missing.run();
  expect(first.pending).toMatchObject({
    question: expect.stringContaining("The record of assembly a:contacts is missing."),
    state: { kind: "assembly-repair", repairs: ["replace", "detach"] },
  });
  const only = await missing.answer(first, "replace");
  expect(only.next, only.summary).toEqual({ kind: "pending" });
  expect(only.pending).toMatchObject({
    question: expect.stringContaining("It cannot be restored from accepted history."),
    form: { kind: "pick", options: [{ key: "detach" }] },
    state: { kind: "assembly-repair", id: "a:contacts", repairs: ["detach"] },
  });
  const detached = await missing.answer(only, "detach");
  expect(detached.next, detached.summary).toEqual({ kind: "done" });
  expect(detached.summary).toBe(
    "Detached assembly a:contacts; every part is kept as a template instance",
  );
  expect(
    missing.mutate.mock.calls.map(([, request]) => [
      request.operation,
      request.assemblyId,
      request.catalogChanges,
    ]),
  ).toEqual([
    ["catalog-instance-update", undefined, { fills: email }],
    ["catalog-assembly-update", "a:contacts", { repair: { kind: "replace" } }],
    ["catalog-assembly-detach", "a:contacts", undefined],
  ]);
});

test("a shared slot the assembly cannot change offers only this part, and says why and that the other parts keep the parameter's value (KST_ASSEMBLY_SHARED_PARAM_SLOT)", async () => {
  // Each refusal's question says why the whole assembly is not offered.
  for (const [refusal, why] of [
    // The parameter names the assembly's collection: no assembly update changes it.
    [
      sharedSlotRefusal("override-assembly-part", { unchangeable: ["titleField"] }),
      "titleField names the assembly's collection, which an assembly update keeps",
    ],
    // A parameter whose value the classifier cannot ask, and a change that takes two parameters.
    [
      sharedSlotRefusal("update-assembly-params", { params: ["fields"] }),
      "A value for parameter fields cannot be chosen in this question",
    ],
    [
      sharedSlotRefusal("update-assembly-params", { params: ["titleField", "fields"] }),
      "The change takes more than one parameter",
    ],
  ] as const) {
    const h = await assemblyEditHarness(unshared(refusal));
    const asked = await h.run();
    expect(asked.next, asked.summary).toEqual({ kind: "pending" });
    expect(asked.summary).toBe(
      "The slot is shared across the assembly; confirm changing it in this part only",
    );
    expect(asked.pending!.question).toContain(why);
    expect(optionsOf(asked)).toEqual([{ key: "part", label: "Only this part" }]);
    expect(asked.pending!.state).not.toHaveProperty("assemblyParam");
    const part = await h.answer(asked, "part");
    expect(part.next, part.summary).toEqual({ kind: "done" });
    expect(
      h.mutate.mock.calls.map(([, request]) => [request.operation, request.catalogChanges]),
    ).toEqual([
      ["catalog-instance-update", { fills: email }],
      ["catalog-instance-update", { fills: email, override: true }],
    ]);
  }
});

test("a run nobody can answer ends with the shared slot's refusal instead of a handoff, on either route (KST_ASSEMBLY_SHARED_PARAM_SLOT)", async () => {
  const generation = {
    kind: "generate",
    origin: "application",
    instructions: "run",
    runLine: "The run cannot ask.",
  } as const;
  for (const route of ["classifier-only", "classifier-then-agent"] as const) {
    const h = await assemblyEditHarness(sharedSlot);
    const outcome = await h.controller.run({
      ...input,
      message: h.message,
      mode: "generation",
      route,
      generation,
    });
    // The handoff turn is draft-only, where neither catalog update runs: the refusal names both calls instead.
    expect(outcome.next, route).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_ASSEMBLY_SHARED_PARAM_SLOT",
        repair: {
          id: "update-assembly-params",
          params: { id: "a:contacts", params: ["titleField"], instance: "i:main", override: true },
        },
      },
    });
    expect(outcome.pending, route).toBeUndefined();
    expect(h.mutate, route).toHaveBeenCalledTimes(1);
  }
});

test("a hand-edited instance's update is sent without a repair; a run nobody can answer ends with the merge's conflict refusal on either route (KST_TEMPLATE_INSTANCE_DIVERGED)", async () => {
  const generation = {
    kind: "generate",
    origin: "application",
    instructions: "run",
    runLine: "The run cannot ask.",
  } as const;
  for (const route of ["classifier-only", "classifier-then-agent"] as const) {
    const h = await assemblyEditHarness(
      (request) =>
        request.operation === "catalog-instance-update" ? divergedRefusal("i:main") : undefined,
      undefined,
      "diverged",
    );
    const outcome = await h.controller.run({
      ...input,
      message: h.message,
      mode: "generation",
      route,
      generation,
    });
    expect(outcome.next, route).toEqual({ kind: "refused", diagnostic: divergedRefusal("i:main") });
    expect(outcome.pending, route).toBeUndefined();
    expect(
      h.mutate.mock.calls.map(([, request]) => [request.operation, request.catalogChanges]),
      route,
    ).toEqual([["catalog-instance-update", { fills: email }]]);
  }
});

test("hand edits an update cannot keep ask replace or detach after the refused update; replace resends the same fills with the repair and asks the classifier nothing more", async () => {
  const missing = {
    code: "KST_TEMPLATE_INSTANCE_MEMBER_MISSING",
    fault: "user" as const,
    message: "Template instance i:main is missing member root/0",
    repair: {
      id: "replace-catalog-instance",
      params: { id: "i:main", discardEdits: true, key: "root", use: 0 },
    },
  };
  for (const [refusal, phrase] of [
    [
      divergedRefusal("i:main"),
      "hand edits that change the same code as this update (slot titleField)",
    ],
    [missing, "hand edits that removed one of its declarations"],
  ] as const) {
    const h = await assemblyEditHarness(
      (request) =>
        request.operation === "catalog-instance-update" &&
        request.catalogChanges?.repair === undefined
          ? refusal
          : undefined,
      undefined,
      "diverged",
    );
    const asked = await h.run();
    expect(asked.pending, refusal.code).toMatchObject({
      question: `This instance has ${phrase}. Replace it with the template's code, discarding every hand edit, and make this update? Or detach it, keeping its source as ordinary code, without this update?`,
      form: { kind: "pick", options: [{ key: "replace" }, { key: "detach" }] },
      state: { kind: "instance-repair", id: "i:main" },
    });
    const asks = h.fetch.mock.calls.length;
    const replaced = await h.answer(asked, "replace");
    expect(replaced.next, refusal.code).toEqual({ kind: "done" });
    expect(h.fetch.mock.calls.length, refusal.code).toBe(asks);
    expect(
      h.mutate.mock.calls.map(([, request]) => [request.operation, request.catalogChanges]),
      refusal.code,
    ).toEqual([
      ["catalog-instance-update", { fills: email }],
      [
        "catalog-instance-update",
        { fills: email, repair: { kind: "replace", discardEdits: true } },
      ],
    ]);
  }
});

const CONFIRMATION = {
  assessmentId: `aa2_b3:${"e".repeat(32)}` as const,
  reasons: ["impact-gaps-relevant"] as [string],
};
/**
 * A detach over the scripted host, up to its repair question: `assembly` detaches a:contacts, whose
 * record is missing and cannot be restored; `instance` detaches the hand-edited i:main. `next`
 * scripts the host's next answer and whether it leaves the working draft dirty; `held` answers the
 * repair question with the detach, which the host writes into the draft and whose admission asks
 * for confirmation.
 */
async function detachHarness(kind: "instance" | "assembly") {
  const missing = {
    code: "KST_ASSEMBLY_RECORD_MISSING",
    fault: "user" as const,
    message: "Assembly record a:contacts is missing",
    repair: { id: "detach-assembly", params: { id: "a:contacts" } },
  };
  const h = await assemblyEditHarness(
    (request) =>
      request.operation !== "catalog-instance-update"
        ? undefined
        : kind === "assembly"
          ? missing
          : request.catalogChanges?.repair === undefined
            ? divergedRefusal("i:main")
            : undefined,
    undefined,
    kind === "instance" ? "diverged" : "clean",
  );
  const draft = h.observed.draft as { dirty: boolean };
  const settled = { revision: 1 as const, target, basis, draft: h.observed.draft, diagnostics: [] };
  const repair = await h.run();
  expect(optionsOf(repair).map((row) => row.key)).toEqual(
    kind === "instance" ? ["replace", "detach"] : ["detach"],
  );
  const next = (dirty: boolean, result: Partial<SourceTargetResultV1>) =>
    h.mutate.mockImplementationOnce(async () => {
      draft.dirty = dirty;
      return { ...settled, ...result } as never;
    });
  const held = () => {
    next(true, {
      status: "confirmation-required",
      confirmation: { ...CONFIRMATION, operationId: "ti1_b3:detach" },
    });
    return h.answer(repair, "detach");
  };
  const operation =
    kind === "instance"
      ? ("catalog-instance-detach" as const)
      : ("catalog-assembly-detach" as const);
  return {
    ...h,
    repair,
    next,
    held,
    operation,
    operations: () => h.mutate.mock.calls.map(([, request]) => request.operation),
  };
}
const KINDS = ["instance", "assembly"] as const;

test("a detach whose admission needs approval waits in the working draft: Approve accepts that draft with the confirmation, Reject and Cancel discard it", async () => {
  for (const kind of KINDS)
    for (const action of ["approve", "reject", "cancel"] as const) {
      const h = await detachHarness(kind);
      const asked = await h.held();
      // The marker-only detach joined the draft and its admission asked for confirmation; nothing is saved.
      expect(asked.next, asked.summary).toEqual({ kind: "pending" });
      expect(asked.pending).toMatchObject({
        form: { kind: "confirm", summary: "impact-gaps-relevant" },
        state: {
          operation: h.operation,
          confirmation: CONFIRMATION,
          ...(kind === "instance"
            ? { kind: "instance-approval", instanceMutation: { id: "i:main" } }
            : { kind: "assembly-approval", assemblyMutation: { id: "a:contacts" } }),
        },
      });
      // The question's basis is the draft that holds the detach, and its answer reads no catalog.
      const print = (asked.pending!.state as { fingerprint: { draft: string; catalog?: string } })
        .fingerprint;
      expect([print.draft === "clean", print.catalog]).toEqual([false, undefined]);
      h.next(
        false,
        action === "approve" ? { savedBasis: basis, status: "saved" } : { status: "discarded" },
      );
      // A dirty project draft refuses every other classifier turn (KST_WORKING_DRAFT_PENDING); these answers act on that draft.
      const answered =
        action === "cancel" ? await h.cancel(asked) : await h.confirm(asked, action === "approve");
      const name = `${kind} ${action}`;
      expect(answered.next, name).toEqual(
        action === "cancel" ? { kind: "done", dropped: true } : { kind: "done" },
      );
      expect(answered.summary, name).toBe(
        {
          approve: "Saved after approval",
          reject: "Rejected; the detach was discarded and nothing was saved",
          cancel: "Dropped the question; the detach was discarded and nothing was saved",
        }[action],
      );
      const last = h.mutate.mock.calls.at(-1)![1];
      expect([last.operation, last.confirmation, last.instanceId, last.assemblyId], name).toEqual(
        action === "approve"
          ? ["accept-draft", CONFIRMATION, undefined, undefined]
          : ["discard-draft", undefined, undefined, undefined],
      );
      expect(h.operations().slice(-2), name).toEqual([
        h.operation,
        action === "approve" ? "accept-draft" : "discard-draft",
      ]);
    }
  // Another request over that draft still refuses.
  const blocked = await assemblyEditHarness(() => undefined);
  (blocked.observed.draft as { dirty: boolean }).dirty = true;
  expect((await blocked.run()).next).toMatchObject({
    kind: "refused",
    diagnostic: { code: "KST_WORKING_DRAFT_PENDING" },
  });
});

test("a typed message while a detach awaits approval shows the question again; Cancel of any other question discards nothing", async () => {
  for (const kind of KINDS) {
    const h = await detachHarness(kind);
    // Cancel of the repair question, which holds nothing in the draft, only drops it.
    const sent = h.mutate.mock.calls.length;
    expect(await h.cancel(h.repair), kind).toMatchObject({
      summary: "Dropped the question; nothing was built",
      next: { kind: "done", dropped: true },
    });
    expect(h.mutate, kind).toHaveBeenCalledTimes(sent);
    const asked = await h.held();
    const before = [h.mutate.mock.calls.length, h.fetch.mock.calls.length];
    // The same question and state: the classifier is asked nothing and the host is sent nothing.
    const again = await h.reply(asked, "no, do not detach it");
    expect(again.next, kind).toEqual({ kind: "pending" });
    expect(again.summary, kind).toBe("Asked again: Approve this change?");
    expect(again.pending, kind).toEqual(asked.pending);
    expect([h.mutate.mock.calls.length, h.fetch.mock.calls.length], kind).toEqual(before);
    // Once the draft is no longer the one the question was asked over, it is the user's to settle: a typed
    // message refuses KST_WORKING_DRAFT_PENDING, and neither Cancel nor Reject discards a draft that holds more than the detach.
    (h.observed.files as { path: string; source: string }[]).push({
      path: "src/Other.tsx",
      source: "export const other = 1;",
    });
    expect((await h.reply(again, "no, do not detach it")).next, kind).toMatchObject({
      kind: "refused",
      diagnostic: { code: "KST_WORKING_DRAFT_PENDING" },
    });
    for (const stale of [await h.cancel(again), await h.confirm(again, false)]) {
      expect(stale.next, kind).toMatchObject({ kind: "refused" });
      expect(stale.summary, kind).toContain("the working draft changed since the question");
    }
    expect(h.mutate, kind).toHaveBeenCalledTimes(before[0]!);
    // Over the draft it was asked over, the shown-again question is answered like the first.
    (h.observed.files as unknown[]).pop();
    h.next(false, { status: "discarded" });
    expect((await h.confirm(again, false)).summary, kind).toBe(
      "Rejected; the detach was discarded and nothing was saved",
    );
    expect(h.operations().at(-1), kind).toBe("discard-draft");
  }
});

test("a detach the draft's admission refuses leaves the working draft and ends with that refusal, at its first submission and after Approve", async () => {
  const admission = {
    code: "KST_ASSEMBLY_MEMBERSHIP_CONFLICT",
    fault: "user" as const,
    message: "Template instance i:record names assembly a:contacts, which lists it detached",
    repair: { id: "detach-catalog-instance", params: { id: "i:record" } },
  };
  const stale = {
    code: "KST_CONFIRMATION_STALE",
    fault: "user" as const,
    message: "The pending change no longer has the approved assessment",
    repair: { id: "reconfirm-pending-change", params: { reason: "draft-changed" } },
  };
  const discarded = "; the unsaved detach was discarded from the working draft";
  for (const kind of KINDS) {
    // The host wrote the detach into the clean draft and its admission refused: `drafted` with the diagnostics.
    const first = await detachHarness(kind);
    first.next(true, { status: "drafted", diagnostics: [admission] });
    first.next(false, { status: "discarded" });
    const refused = await first.answer(first.repair, "detach");
    expect(refused.next, kind).toEqual({ kind: "refused", diagnostic: admission });
    expect(refused.summary, kind).toBe(`${admission.message}${discarded}`);
    expect(first.operations().slice(-2), kind).toEqual([first.operation, "discard-draft"]);
    // The same after Approve, and for an approval the assessment no longer matches.
    for (const [diagnostic, summary] of [
      [admission, `${admission.message}${discarded}`],
      [
        stale,
        `The assessment changed since your approval. Nothing was saved; send the request again to review the new assessment${discarded}`,
      ],
    ] as const) {
      const h = await detachHarness(kind);
      const asked = await h.held();
      h.next(true, { status: "drafted", diagnostics: [diagnostic] });
      h.next(false, { status: "discarded" });
      const outcome = await h.confirm(asked, true);
      expect(outcome.next, `${kind} ${diagnostic.code}`).toEqual({ kind: "refused", diagnostic });
      expect(outcome.summary, `${kind} ${diagnostic.code}`).toBe(summary);
      expect(h.operations().slice(-3), `${kind} ${diagnostic.code}`).toEqual([
        h.operation,
        "accept-draft",
        "discard-draft",
      ]);
    }
  }
});

// ---------------------------------------------------------------------------------------------
// Element edits: the edit round, the target, the capability
// registry's set label, set color and set size, the render-scope question and the approval of one
// `nf-edit`. The catalog's element reads are the host's own functions over the normalized source;
// the classifier and the save are scripted.

const ELEMENT_FILES = [
  {
    path: "src/app.tsx",
    source: `import { For } from "solid-js";
import { Twice, Looped } from "./parts";
const rows = [{ title: "a" }];
export function App() {
  const columns = [{ cell: (row: { title: string }) => <span>Cell text</span> }];
  void columns;
  return <main>
    <h1>Projects</h1>
    <button title="Save project">Save</button>
    <h2>{rows.length}</h2>
    <For each={rows}>{() => <li>Row label</li>}</For>
    <Twice /><Twice />
    <For each={rows}>{() => <Looped />}</For>
  </main>;
}
`,
  },
  {
    path: "src/parts.tsx",
    source: `export function Twice() { return <em>Twice text</em>; }
export function Looped() { return <strong>Looped text</strong>; }
`,
  },
];
// A component whose one use is inside itself.
const RECURSIVE_FILES = [
  {
    path: "src/app.tsx",
    source: `export function App() {
  return <main><h1>Projects</h1></main>;
}
export function Tree(props: { depth: number }) {
  return <section>Node{props.depth > 0 ? <Tree depth={props.depth - 1} /> : null}</section>;
}
`,
  },
];
// Elements that read the same: by what encloses them, by position alone, and a heading whose only other string is its class.
const ALIKE_FILES = [
  {
    path: "src/app.tsx",
    source: `export function App() {
  return <main>
    <section><button>Save</button></section>
    <footer><button>Save</button></footer>
    <p>Same</p>
    <p>Same</p>
    <h1 class="text-xl font-bold">Projects</h1>
  </main>;
}
`,
  },
];
// Catalog components: a default Button, one with a color class, one whose class is computed, two card titles, a plain heading and a Button under <For>.
const STYLED_FILES = [
  {
    path: "src/app.tsx",
    source: `import { For } from "solid-js";
import { Button, CardTitle, cn } from "karst/catalog";
const rows = [1];
const wide = true;
export function App() {
  return <main>
    <Button>Save</Button>
    <Button class="bg-green-500 px-8">Publish</Button>
    <Button class={cn("px-4", wide && "w-full")}>Share</Button>
    <CardTitle>Orders</CardTitle>
    <CardTitle>Invoices</CardTitle>
    <h2 class="text-xl">Recent</h2>
    <For each={rows}>{() => <Button>Open</Button>}</For>
  </main>;
}
`,
  },
];
type ElementFiles = typeof ELEMENT_FILES;
/** A program as an edit's target, at its saved head. */
const PROGRAM = {
  target: { kind: "program", programId: "notes" },
  basis: { kind: "program", intent: "update", head: `mpr1_b3:${"e".repeat(64)}` },
} as const;
/** A key or pattern the classifier picks, a tie, or `weights`: each pattern's option with that probability and every other option none. */
type ScriptedPick =
  | string
  | RegExp
  | { readonly tie: readonly RegExp[] }
  | { readonly weights: readonly (readonly [RegExp | string, number])[] };
type MutateRequest = Parameters<SourceTargetToolHostV1["mutate"]>[1];
const elementSources = new Map<
  ElementFiles,
  Promise<{
    readonly norm: Awaited<ReturnType<typeof normalizeProjectSourcesForDerive>>;
    readonly semantic: NonNullable<SourceTargetToolObservationV1["semantic"]>;
  }>
>();
/** The application projection of a set of element files and its owned declarations, derived once. */
const projections = new Map<string, ReturnType<typeof deriveApplicationProjectionV1>>();
const projectionKeys = new Map<ElementFiles, number>();
const projectionOf = (
  files: ElementFiles,
  owned: readonly CatalogOwnedDeclarationV1[],
  derive: () => ReturnType<typeof deriveApplicationProjectionV1>,
) => {
  if (!projectionKeys.has(files)) projectionKeys.set(files, projectionKeys.size);
  const key = `${projectionKeys.get(files)}:${JSON.stringify(owned)}`;
  if (!projections.has(key)) projections.set(key, derive());
  return projections.get(key)!;
};
/** A set of element files normalized once, with the semantic facts of their clean accepted observation. */
const elementFacts = (files: ElementFiles) => {
  if (!elementSources.has(files))
    elementSources.set(
      files,
      (async () => {
        const norm = await normalizeProjectSourcesForDerive(files, {
          catalogRecords: FIXTURE_CATALOG_RECORDS,
          authorImportableMembership: acceptedSourceAuthorImportableMembership(),
          nodeBuiltinImports: "admitted",
        });
        const roster = authoredSiteRoster({
          revision: 1,
          head: basis.snapshot.head,
          rows: deriveAuthenticatedAuthoredSiteRows(norm),
        });
        return {
          norm,
          semantic: createSourceFactsV1({
            roster,
            norm,
          }),
        };
      })(),
    );
  return elementSources.get(files)!;
};

/**
 * A project of plain elements over a scripted host. `picks` answer Choices by question id (an option
 * key, a pattern over the criterion, or a tie); unscripted Choices take `edit`, `nothing`, the
 * first quoted phrase, or `none`. `changes` are the capabilities classifier says the request includes,
 * the text change alone by default. `owned` names declarations a template instance `i:owned` owns,
 * under `ownedName` (or, given as `[opening, name]`, under `name`); `hideOwned` keeps them from the controller's list, so only the element read
 * knows them. `writable` is what the element read says of a path. `result` scripts the save; the
 * default saves. `said` answers a yes/no question whose instructions match, which is how a candidate
 * or a form's switch is scripted; `instances` lists that many template instances that own nothing,
 * which all read the same under `alike`. A target chosen among the candidates has its questions
 * under ids that start with its key: `picks` and the defaults also answer them by the id without
 * the key, and `about` scripts the questions that name a thing (`thing` matches their instructions):
 * the capabilities the request includes for it, and its picks by the id without the key.
 * `sets` are the saves submitted, a change set as its entries. `collections` are the project's
 * collections as the catalog reads them. `check` scripts the catalog's check mode, which checks
 * every edit as it is (`checks` are the edits checked); the default checks it as changing source.
 * `values` gives the catalog its declaration value reads, with every module run by `executor`;
 * `valueFacts` reads one by its source's opening.
 * Template instance `i:owned` reads as a clean instance with no slot. `program` makes the target
 * program `notes` (`PROGRAM`): its basis is the program's head, its entry the default
 * export among its modules, and the interpreter runs every module, as for every program.
 * `graph` gives the host an application graph read:
 * `derive` derives it from the files, with `i:owned` as its one template instance (its first owned
 * declaration the root, the others members, each with its member marker), at the observed
 * basis; `refused`, `fault` and `basis` refuse it KST_WORKING_DRAFT_PENDING, throw, or read it at another basis.
 * `limits` replace the classifier client's request limits.
 */
type Capability = "label" | "color" | "size" | "prop" | "visibility" | "remove" | "move";
async function elementEditHarness(
  options: {
    readonly picks?: Readonly<Record<string, ScriptedPick>>;
    readonly nouls?: Readonly<Record<string, number>>;
    readonly said?: readonly (readonly [RegExp, number])[];
    readonly instances?: number;
    readonly alike?: boolean;
    readonly about?: readonly {
      readonly thing: RegExp;
      readonly changes?: Readonly<Partial<Record<Capability, number>>>;
      readonly picks?: Readonly<Record<string, ScriptedPick>>;
    }[];
    readonly changes?: readonly Capability[];
    readonly message?: string;
    readonly collections?: readonly CollectionV1[];
    readonly owned?: readonly (string | readonly [opening: string, name: string])[];
    readonly ownedName?: string;
    readonly hideOwned?: boolean;
    readonly files?: ElementFiles;
    readonly writable?: (path: string) => boolean;
    readonly noElementFacts?: boolean;
    readonly check?: (
      edit: SourceTargetNfEditV1 | { readonly batch: readonly unknown[] },
    ) => SourceEditCheckV1;
    readonly values?: boolean;
    readonly executor?: "esm" | "interpreter";
    readonly program?: boolean;
    readonly graph?: "derive" | "refused" | "fault" | "basis";
    readonly limits?: Partial<ClassifierConfiguration>;
    readonly result?: (
      request: MutateRequest,
      call: number,
    ) => Partial<SourceTargetResultV1> | undefined;
  } = {},
) {
  const files = options.files ?? ELEMENT_FILES;
  const { norm, semantic } = await elementFacts(files);
  /** The `nth` element, in source order, whose source starts with `opening`. */
  const rowOf = (opening: string, nth = 0) => {
    const row = semantic.rows.filter(
      (fact) => fact.row.kind === "element" && fact.source.startsWith(opening),
    )[nth];
    if (row === undefined) throw new Error(`no element ${opening}`);
    return row;
  };
  const handle = (opening: string, nth = 0) => {
    const row = rowOf(opening, nth);
    return {
      kind: "node" as const,
      path: row.coverage.path,
      id: row.row.contentId,
      occurrence: row.row.occurrencePath.map((step) => step.index),
    };
  };
  const owned: CatalogOwnedDeclarationV1[] = (options.owned ?? []).map((at) => {
    const [opening, name] = typeof at === "string" ? [at, options.ownedName ?? "Owned"] : at;
    const row = rowOf(opening);
    return {
      instance: "i:owned",
      path: row.coverage.path,
      name,
      index: row.row.occurrencePath[0]!.index,
    };
  });
  const at = options.program === true ? PROGRAM : { target, basis };
  const observed = {
    target: at.target,
    basis: at.basis,
    draftBasis: at.basis,
    draft: { generation: 0, dirty: false, invalidated: false },
    files,
    acceptedFiles: files,
    semantic,
  } as SourceTargetToolObservationV1;
  const saved = {
    revision: 1 as const,
    target: at.target,
    basis: at.basis,
    savedBasis: at.basis,
    status: "saved" as const,
    draft: observed.draft,
    diagnostics: [],
  };
  const mutate = vi.fn<SourceTargetToolHostV1["mutate"]>(
    async (_, request): Promise<SourceTargetResultV1> =>
      ({
        ...saved,
        ...options.result?.(request, mutate.mock.calls.length),
      }) as SourceTargetResultV1,
  );
  const status = { integrity: "clean", item: "resolved", upgrade: "none" };
  // The derivation reads `i:owned` as one instance whose root is the first owned declaration, which carries its marker.
  const derived =
    options.graph === undefined || options.graph === "fault" || options.graph === "refused"
      ? undefined
      : projectionOf(files, owned, () =>
          deriveApplicationProjectionV1({
            facts: semantic,
            norm,
            collections: applicationProjectionCollectionsV1(norm),
            ...(owned.length === 0
              ? {}
              : {
                  catalog: {
                    collections: [],
                    owned,
                    instances: [
                      {
                        id: "i:owned",
                        item: "library:Banner",
                        name: owned[0]!.name,
                        path: owned[0]!.path,
                        status,
                      },
                    ],
                    assemblies: [],
                  } as never,
                }),
          }),
        );
  const applicationGraph = vi.fn<NonNullable<SourceTargetToolHostV1["applicationGraph"]>>(
    async () => {
      if (options.graph === "fault") throw new Error("the graph read failed");
      if (options.graph === "refused")
        return {
          kind: "refused",
          diagnostics: [
            {
              code: "KST_WORKING_DRAFT_PENDING",
              message: "dirty",
              fault: "user",
              repair: { id: "settle-working-draft", params: {} },
            },
          ],
        } as never;
      const at =
        options.graph === "basis"
          ? { ...basis, snapshot: { ...basis.snapshot, revision: 4 } }
          : observed.basis;
      return {
        kind: "read",
        basis: at,
        draftBasis: at,
        draft: observed.draft,
        graph: {
          basis: at,
          ...(derived!.incomplete === undefined ? {} : { incomplete: derived!.incomplete }),
          rows: derived!.rows,
          edges: derived!.edges,
          modules: Object.fromEntries(derived!.modules),
        },
      } as never;
    },
  );
  const host: SourceTargetToolHostV1 = {
    observe: async () => observed,
    mutate,
    recover: async () => null,
    ...(options.graph === undefined ? {} : { applicationGraph }),
    instances: async (_, request) =>
      request.query.kind === "read" && request.query.id === "i:owned"
        ? {
            basis: observed.basis,
            draftBasis: observed.basis,
            draft: observed.draft,
            result: {
              kind: "read",
              instance: {
                record: {
                  id: "i:owned",
                  item: "library:Banner",
                  version: `v:${"a".repeat(32)}`,
                  seal: `b3:${"b".repeat(32)}`,
                  fills: {},
                },
                root: { name: "Owned", path: owned[0]!.path },
                members: [{ key: "root", use: 0, name: "Owned", path: owned[0]!.path }],
                status,
              },
            } as never,
          }
        : {
            basis: observed.basis,
            draftBasis: observed.basis,
            draft: observed.draft,
            result: {
              kind: "listed",
              instances: [
                ...Array.from({ length: options.instances ?? 0 }, (_, index) => {
                  const at = options.alike === true ? "" : String(index);
                  return {
                    id: `i:n${index}`,
                    item: "library:Banner",
                    name: `Banner${at}`,
                    path: `src/banner${at}.tsx`,
                    status,
                  };
                }),
                ...(owned.length === 0
                  ? []
                  : [
                      {
                        id: "i:owned",
                        item: "library:Banner",
                        name: "Owned",
                        path: owned[0]!.path,
                        status,
                      },
                    ]),
              ],
            } as never,
          },
  };
  const executor = options.executor ?? (options.program === true ? "interpreter" : "esm");
  const programModule = (path: string) =>
    path.startsWith(`karst-programs/${PROGRAM.target.programId}/`);
  const renderScope =
    options.program === true
      ? sourceRenderScopesV1({
          catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
          files: norm.files,
          entry: sourceEntryComponentV1(norm.files, programModule)!,
          mountable: programModule,
        })
      : sourceRenderScopesV1({
          catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
          files: norm.files,
          entry: { path: "src/app.tsx", name: "App" },
        });
  const declarationAt = (row: (typeof semantic.rows)[number]) =>
    sourceDeclarationFactsV1({
      files: norm.files,
      owned,
      writable: options.writable ?? (() => true),
      executor,
      renderScope,
      declaration: {
        kind: "node",
        path: row.coverage.path,
        id: row.row.contentId,
        occurrence: row.row.occurrencePath.map((step) => step.index),
      },
    });
  /** The value facts of the declaration whose source starts with `opening`. */
  const valueFacts = (opening: string) =>
    declarationAt(
      semantic.rows.find(
        (fact) => fact.row.kind === "declaration" && fact.source.startsWith(opening),
      )!,
    )!;
  /** What the catalog checked: an `nf-edit`, or a batch's `{ batch }`. */
  const checks: (SourceTargetNfEditV1 | { readonly batch: readonly unknown[] })[] = [];
  const checkEdit = async (
    edit: { readonly nfEdit: SourceTargetNfEditV1 } | { readonly batch: readonly unknown[] },
  ): Promise<SourceEditCheckV1> => {
    const checked = "nfEdit" in edit ? edit.nfEdit : edit;
    checks.push(checked);
    return (
      options.check?.(checked) ?? { kind: "checked", changed: true, modules: [], unreferenced: [] }
    );
  };
  const catalog = async () => ({
    list: async () => [{ template: { library: "Banner" }, description: "A banner", slots: [] }],
    read: async () => [],
    expressionSlot: async () => undefined,
    checkEdit,
    ...NO_COLLECTIONS,
    collections: async () => options.collections ?? [],
    ownedDeclarations: async () => (options.hideOwned === true ? [] : owned),
    elementFacts: async (address: AuthoredSiteAddress) => {
      const row = semantic.rows.find(
        (fact) =>
          fact.address.rosterId === address.rosterId &&
          authoredSiteRefKey(fact.address.ref) === authoredSiteRefKey(address.ref),
      )!;
      return sourceElementFactsV1({
        files: norm.files,
        owned,
        writable: options.writable ?? (() => true),
        executor,
        renderScope,
        element: {
          kind: "node",
          path: row.coverage.path,
          id: row.row.contentId,
          occurrence: row.row.occurrencePath.map((step) => step.index),
        },
      })!;
    },
    ...(options.noElementFacts === true ? { elementFacts: undefined } : {}),
    ...(options.values === true
      ? {
          declarationFacts: async (address: AuthoredSiteAddress) =>
            declarationAt(
              semantic.rows.find(
                (fact) =>
                  fact.address.rosterId === address.rosterId &&
                  authoredSiteRefKey(fact.address.ref) === authoredSiteRefKey(address.ref),
              )!,
            ),
        }
      : {}),
  });
  const requests: Record<
    string,
    {
      readonly type: string;
      readonly instructions: string;
      readonly criteria?: Record<string, string>;
    }
  >[] = [];
  const states: Record<string, unknown>[] = [];
  const changes: readonly string[] = options.changes ?? ["label"];
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    const body = JSON.parse(init!.body as string);
    requests.push(body.questions);
    states.push(body.state);
    const answers = Object.fromEntries(
      Object.entries(body.questions as (typeof requests)[number]).map(([id, question]) => {
        // A chosen target's id without its candidate key, and what the script says about the thing the question names.
        const base = id.replace(/^(?:[ed]\d+|i:[a-z0-9]+)-(?=edit-)/u, "");
        const thing = options.about?.find((row) => row.thing.test(question.instructions));
        if (question.type === "noul") {
          const capability = /^edit-cap-(label|color|size|prop|visibility|remove|move)$/u.exec(
            base,
          )?.[1] as Capability | undefined;
          return [
            id,
            {
              type: "noul",
              noul:
                options.nouls?.[id] ??
                (capability === undefined
                  ? (options.said?.find(([pattern]) => pattern.test(question.instructions))?.[1] ??
                    0)
                  : thing?.changes === undefined
                    ? changes.includes(capability)
                      ? 1
                      : 0
                    : (thing.changes[capability] ?? 0)),
            },
          ];
        }
        const criteria = question.criteria!;
        const keys = Object.keys(criteria);
        const keyOf = (pick: string | RegExp): string => {
          const key =
            typeof pick === "string"
              ? pick
              : keys.find((candidate) => pick.test(criteria[candidate]!));
          if (key === undefined || !keys.includes(key))
            throw new Error(
              `scripted classifier: no option ${String(pick)} of ${id} in ${JSON.stringify(criteria)}`,
            );
          return key;
        };
        const pick =
          options.picks?.[id] ??
          thing?.picks?.[base] ??
          options.picks?.[base] ??
          ("edit" in criteria && "new" in criteria
            ? "edit"
            : "nothing" in criteria
              ? "nothing"
              : base === "edit-label-text"
                ? "s0"
                : "none" in criteria
                  ? "none"
                  : keys[0]!);
        if (typeof pick === "object" && "weights" in pick) {
          const weights = new Map(
            pick.weights.map(([pattern, weight]) => [keyOf(pattern), weight]),
          );
          const probabilities = Object.fromEntries(keys.map((key) => [key, weights.get(key) ?? 0]));
          const top = [...weights].sort((left, right) => right[1] - left[1])[0]!;
          return [id, { type: "choice", choice: top[0], confidence: top[1], probabilities }];
        }
        const tied =
          typeof pick === "object" && "tie" in pick
            ? pick.tie.map(keyOf)
            : [keyOf(pick as string | RegExp)];
        const rest = keys.filter((key) => !tied.includes(key));
        const share =
          tied.length === 1 ? 1 : rest.length === 0 ? 1 / tied.length : 0.9 / tied.length;
        const probabilities = Object.fromEntries(
          keys.map((key) => [
            key,
            tied.includes(key) ? share : (1 - share * tied.length) / rest.length,
          ]),
        );
        return [id, { type: "choice", choice: tied[0], confidence: share, probabilities }];
      }),
    );
    return new Response(
      JSON.stringify({
        model: "jev-1.13.0",
        answers,
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
      { status: 200 },
    );
  });
  const controller = createClassifierController({
    catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
    host: () => classifierHost(host),
    catalog,
    spellCheck: async () => false,
    client: createClassifierClient({
      selection: apiKeySelection("test"),
      fetch,
      egressAvailable: true,
      ...(options.limits === undefined
        ? {}
        : { configuration: { ...CLASSIFIER_CONFIGURATION, ...options.limits } }),
    }),
  });
  const message = options.message ?? 'make it say "Welcome home!"';
  const run = (extra: Partial<ClassifierTurnInput> = {}) =>
    controller.run({ ...input, target: at.target, message, ...extra });
  const answer = (
    asked: ClassifierTurnOutcome,
    reply: ClassifierAnswerV1,
    extra: Partial<ClassifierTurnInput> = {},
  ) =>
    controller.run({
      ...input,
      target: at.target,
      message: "answered",
      pending: { turnId: "classifier_element", request: message, pending: asked.pending! },
      answer: { turnId: "classifier_element", answer: reply },
      ...extra,
    });
  /** The ids of every question sent, one array per classifier request. */
  const sent = () => requests.map((questions) => Object.keys(questions));
  const edits = () =>
    mutate.mock.calls.map(([, request]) => [
      request.operation,
      request.nfEdit,
      request.confirmation,
    ]);
  const sets = () =>
    mutate.mock.calls.map(([, request]) =>
      request.operation === "application-write"
        ? request.applicationWrite?.operations
        : [request.operation, request.nfEdit],
    );
  return {
    controller,
    mutate,
    requests,
    states,
    observed,
    message,
    run,
    answer,
    sent,
    edits,
    sets,
    handle,
    checks,
    valueFacts,
    applicationGraph,
  };
}
const text = (value: string) => ({ kind: "text" as const, text: value });
/** The edit round's questions: the target, each capability's membership and arguments, then the leftover check. */
const EDIT_ROUND_IDS = [
  "edit-target",
  "edit-cap-label",
  "edit-label-text",
  "edit-cap-prop",
  "edit-cap-color",
  "edit-color-role",
  "edit-color-hue",
  "edit-color-shade",
  "edit-color-word",
  "edit-cap-size",
  "edit-size-role",
  "edit-size-direction",
  "edit-size-amount",
  "edit-cap-visibility",
  "edit-visibility-way",
  "edit-cap-remove",
  "edit-cap-move",
  "edit-leftover",
];

test("an edit asks its target, capabilities, arguments and leftover in one request and sets a literal content to the exact quoted text", async () => {
  const h = await elementEditHarness({ picks: { "edit-target": /JSX element <h1> / } });
  const outcome = await h.run();
  expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
  expect(outcome.summary).toBe(
    'Changed "Projects" <h1> in App (src/app.tsx): text: "Welcome home!"',
  );
  // Round 1, whether more than one thing changes, the edit round, the review. An element whose only literal text is its content takes no follow-up question.
  expect(h.sent().slice(1)).toEqual([
    ["edit-several"],
    EDIT_ROUND_IDS,
    ["review1-leftover", "review1-next"],
  ]);
  expect(h.sent()[0]!.some((id) => id.startsWith("edit-"))).toBe(false);
  const round = h.requests[2]!;
  // The quoted phrase is offered first and exact; elements are options with their source, and "none of these" closes them.
  expect(round["edit-label-text"]!.criteria!.s0).toBe('"Welcome home!"');
  expect(Object.keys(round["edit-target"]!.criteria!).at(-1)).toBe("none");
  expect(h.mutate.mock.calls).toHaveLength(1);
  expect(h.mutate.mock.calls[0]![1]).toMatchObject({
    operation: "nf-edit",
    basis,
    nfEdit: {
      operations: [
        { kind: "jsx.content.set", target: h.handle("<h1>"), content: text("Welcome home!") },
      ],
    },
  });
  expect(h.mutate.mock.calls[0]![1].nfEdit).not.toHaveProperty("scope");
  expect((outcome.trace as { interpretations: string[] }).interpretations).toEqual([
    'change "Projects" <h1> in App (src/app.tsx)',
    '  text: "Welcome home!"',
  ]);
});

test("an element with a literal text and a string property asks which text, and sets the property classifier names", async () => {
  const picks = { "edit-target": /JSX element <button> /u };
  const h = await elementEditHarness({
    picks: { ...picks, "edit-label-site": /^The property title, now "Save project"/u },
  });
  const outcome = await h.run();
  expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
  expect(h.sent().slice(3)).toEqual([["edit-label-site"], ["review1-leftover", "review1-next"]]);
  expect(h.requests[3]!["edit-label-site"]!.criteria).toEqual({
    content: 'The text written inside the element, now "Save"',
    p0: 'The property title, now "Save project"',
    none: "None of these: the text the request changes is not listed",
  });
  expect(h.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          {
            kind: "jsx.property.set",
            target: h.handle("<button"),
            name: "title",
            valueExpression: '"Welcome home!"',
          },
        ],
      },
      undefined,
    ],
  ]);
  // The content is the other answer; "none of these" is outside the capability and writes nothing.
  const content = await elementEditHarness({ picks: { ...picks, "edit-label-site": "content" } });
  expect((await content.run()).next).toEqual({ kind: "done" });
  expect(content.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          {
            kind: "jsx.content.set",
            target: content.handle("<button"),
            content: text("Welcome home!"),
          },
        ],
      },
      undefined,
    ],
  ]);
  const neither = await elementEditHarness({ picks: { ...picks, "edit-label-site": "none" } });
  expect((await neither.run()).next).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
      repair: { params: { reason: "unsupported-target" } },
    },
  });
  expect(neither.mutate).not.toHaveBeenCalled();
  // A class is never a text the element shows: the heading's content is its only text, and no question asks which.
  const classed = await elementEditHarness({
    files: ALIKE_FILES,
    picks: { "edit-target": /JSX element <h1> /u },
  });
  expect((await classed.run()).next).toEqual({ kind: "done" });
  expect(classed.sent().flat()).not.toContain("edit-label-site");
  expect(classed.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          {
            kind: "jsx.content.set",
            target: classed.handle("<h1"),
            content: text("Welcome home!"),
          },
        ],
      },
      undefined,
    ],
  ]);
});

test("a new request sends no edit question and builds as before", async () => {
  const h = await elementEditHarness({ picks: { q1: "new", target: "c1" }, nouls: { q3: 1 } });
  const outcome = await h.run({ message: "Add a banner on the dashboard page" });
  expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
  expect(
    h
      .sent()
      .flat()
      .some((id) => id.startsWith("edit-")),
  ).toBe(false);
  expect(h.mutate.mock.calls.map(([, request]) => request.operation)).toEqual([
    "catalog-instance-create-set",
  ]);
});

test("elements that read the same are told apart by what encloses them, then by their position, to the classifier, to the user and in the summary", async () => {
  const h = await elementEditHarness({
    files: ALIKE_FILES,
    picks: {
      "edit-target": {
        tie: [/<button> [^\n]*, inside <section>:/u, /<button> [^\n]*, inside <footer>:/u],
      },
    },
  });
  const asked = await h.run();
  expect(asked.next, asked.summary).toEqual({ kind: "pending" });
  const criteria = Object.values(h.requests[2]!["edit-target"]!.criteria!);
  expect(new Set(criteria).size).toBe(criteria.length);
  expect(switchesOf(asked).labels.slice(0, -1)).toEqual([
    '"Save" <button> in App (src/app.tsx), inside <section>',
    '"Save" <button> in App (src/app.tsx), inside <footer>',
  ]);
  const picked = await h.answer(asked, { value: { targets: [switchesOf(asked).keys[1]!] } });
  expect([picked.next, picked.summary]).toEqual([
    { kind: "done" },
    'Changed "Save" <button> in App (src/app.tsx), inside <footer>: text: "Welcome home!"',
  ]);
  expect(h.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          {
            kind: "jsx.content.set",
            target: h.handle("<button>", 1),
            content: text("Welcome home!"),
          },
        ],
      },
      undefined,
    ],
  ]);
  // The same parent: only the position is left. The classifier's pick is one of two the request's words do not tell apart, so the user picks.
  const second = await elementEditHarness({
    files: ALIKE_FILES,
    picks: { "edit-target": /<p> [^\n]*, the 2nd of 2 alike in source order:/u },
  });
  const alike = await second.run();
  // Neither matches the request better, so they are listed in source order.
  expect(switchesOf(alike)).toMatchObject({
    labels: [
      '"Same" <p> in App (src/app.tsx), the 1st of 2 alike in source order',
      '"Same" <p> in App (src/app.tsx), the 2nd of 2 alike in source order',
      "Something not listed",
    ],
    on: [],
  });
  const outcome = await second.answer(alike, { value: { targets: [switchesOf(alike).keys[1]!] } });
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    'Changed "Same" <p> in App (src/app.tsx), the 2nd of 2 alike in source order: text: "Welcome home!"',
  ]);
  expect(second.edits()[0]![1]).toEqual({
    operations: [
      { kind: "jsx.content.set", target: second.handle("<p>", 1), content: text("Welcome home!") },
    ],
  });
  // Words that spell the picked one's text spell its twin's too.
  const spelled = await elementEditHarness({
    files: ALIKE_FILES,
    message: 'make the Same text say "Welcome home!"',
    picks: { "edit-target": /<p> [^\n]*, the 2nd of 2 alike in source order:/u },
  });
  expect(switchesOf(await spelled.run()).labels).toHaveLength(3);
});

test("an element inside a template instance is not an option: its instance is, described by what it contains", async () => {
  const h = await elementEditHarness({ owned: ["<em>"], picks: { "edit-target": "none" } });
  await h.run();
  const criteria = h.requests[2]!["edit-target"]!.criteria!;
  expect(criteria["i:owned"]).toBe(
    'Owned (library:Banner) in src/parts.tsx, a template instance containing <em> "Twice text"',
  );
  expect(
    Object.entries(criteria)
      .filter(([key]) => key !== "i:owned")
      .some(([, criterion]) => criterion.includes("<em>")),
  ).toBe(false);
  expect(
    Object.values(criteria).some((criterion) => criterion.startsWith("JSX element <strong> ")),
  ).toBe(true);
  // Nor is the instance's mount: the instance is the one option for it.
  expect(
    Object.values(criteria).some((criterion) => criterion.startsWith("JSX element <Twice> ")),
  ).toBe(true);
  const mounted = await elementEditHarness({
    owned: ["<em>"],
    ownedName: "Twice",
    picks: { "edit-target": "none" },
  });
  await mounted.run();
  const offered = mounted.requests[2]!["edit-target"]!.criteria!;
  expect(Object.keys(offered)).toContain("i:owned");
  expect(
    Object.values(offered).some((criterion) => criterion.startsWith("JSX element <Twice> ")),
  ).toBe(false);
});

test("the element read is the authority: an element it places inside a template instance, or in a module the target cannot write, is not changed", async () => {
  for (const [name, script, detail] of [
    [
      "instance",
      { owned: ["<em>"], hideOwned: true, picks: { "edit-target": /JSX element <em> /u } },
      'the element "Twice text" <em> in Twice (src/parts.tsx) is inside template instance i:owned, which the classifier changes only through its slots; nothing was saved',
    ],
    [
      "unwritable",
      { writable: () => false, picks: { "edit-target": /JSX element <h1> /u } },
      'this target cannot write src/app.tsx, which holds the element "Projects" <h1> in App (src/app.tsx); nothing was saved',
    ],
  ] as const) {
    const h = await elementEditHarness(script);
    const outcome = await h.run({ route: "classifier-then-agent" });
    expect(outcome.next, name).toMatchObject({
      kind: "handoff",
      prompt: expect.stringContaining(
        `KST_CLASSIFIER_REQUEST_UNCOVERED: Classifier request uncovered (unsupported-target); ${detail}`,
      ),
    });
    expect(h.sent().flat(), name).not.toContain("review1-leftover");
    expect(h.mutate, name).not.toHaveBeenCalled();
  }
});

test("an element not proven to render once asks before writing: change all submits with scope all, leave it changes nothing", async () => {
  // Under <For>, in a render-callback property, in a component used twice, and in a component whose only use is under <For>.
  for (const [opening, question] of [
    ["<li>", '"Row label" <li> in App (src/app.tsx) appears'],
    ["<span>", '"Cell text" <span> in App (src/app.tsx) may appear'],
    ["<em>", '"Twice text" <em> in Twice (src/parts.tsx) appears'],
    ["<strong>", '"Looped text" <strong> in Looped (src/parts.tsx) appears'],
  ] as const) {
    const h = await elementEditHarness({
      picks: { "edit-target": new RegExp(`JSX element ${opening} `, "u") },
    });
    const asked = await h.run();
    expect(asked.next, opening).toEqual({ kind: "pending" });
    // The question names the element and states the change.
    expect(asked.pending!.question, opening).toBe(
      `The element ${question} in more than one place. This change (text: "Welcome home!") applies to every place it appears. Change all, or leave it?`,
    );
    expect(optionsOf(asked), opening).toEqual([
      { key: "all", label: "Change all" },
      { key: "leave", label: "Leave it" },
    ]);
    expect(asked.pending!.state, opening).toMatchObject({
      format: 6,
      kind: "element-scope",
      request: h.message,
      target: expect.stringMatching(/^e\d+$/u),
    });
    // The review ran first; nothing was written.
    expect(h.sent().at(-1), opening).toEqual(["review1-leftover", "review1-next"]);
    expect(h.mutate, opening).not.toHaveBeenCalled();
    const before = h.sent().length;
    const left = await h.answer(asked, { option: "leave" });
    expect([left.next, left.summary], opening).toEqual([
      { kind: "done" },
      "Left the element as it is; nothing was changed",
    ]);
    expect(h.mutate, opening).not.toHaveBeenCalled();
    const all = await h.answer(asked, { option: "all" });
    expect(all.next, `${opening} ${all.summary}`).toEqual({ kind: "done" });
    expect(h.edits(), opening).toEqual([
      [
        "nf-edit",
        {
          operations: [
            { kind: "jsx.content.set", target: h.handle(opening), content: text("Welcome home!") },
          ],
          scope: "all",
        },
        undefined,
      ],
    ]);
    expect(h.sent(), opening).toHaveLength(before);
  }
  // A run nobody can answer hands off, or refuses on classifier-only, before anything is written.
  const generation = {
    kind: "generate",
    origin: "application",
    instructions: "run",
    runLine: "The run cannot ask.",
  } as const;
  for (const route of ["classifier-only", "classifier-then-agent"] as const) {
    const h = await elementEditHarness({ picks: { "edit-target": /JSX element <li> /u } });
    const outcome = await h.run({ mode: "generation", route, generation });
    if (route === "classifier-only")
      expect(outcome.next).toMatchObject({
        kind: "refused",
        diagnostic: {
          code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
          repair: { params: { reason: "unsupported-target" } },
        },
      });
    else
      expect(outcome.next).toMatchObject({
        kind: "handoff",
        prompt: expect.stringContaining(
          'the element "Row label" <li> in App (src/app.tsx) is not proven to render once',
        ),
      });
    expect(h.mutate).not.toHaveBeenCalled();
  }
  // Cancel drops the question, and a saved head that moved since it was asked does not resume: neither writes.
  const h = await elementEditHarness({ picks: { "edit-target": /JSX element <li> /u } });
  const asked = await h.run();
  expect((await h.answer(asked, { cancel: true })).next).toEqual({ kind: "done", dropped: true });
  (h.observed as { basis: unknown }).basis = {
    ...basis,
    snapshot: { ...basis.snapshot, revision: 4 },
  };
  expect((await h.answer(asked, { option: "all" })).next).toMatchObject({
    kind: "refused",
    diagnostic: { code: "KST_CLASSIFIER_QUESTION_STALE", repair: { params: { changed: "head" } } },
  });
  expect(h.mutate).not.toHaveBeenCalled();
});

test("a review that names an uncovered part, a leftover part, no included change and no stated text each write nothing", async () => {
  const target = { "edit-target": /JSX element <h1> /u };
  for (const [name, script, reason] of [
    ["review", { picks: { ...target, "review1-leftover": "s0" } }, "leftover"],
    ["review next", { picks: { ...target, "review1-next": "unsupported" } }, "leftover"],
    ["leftover", { picks: { ...target, "edit-leftover": "s0" } }, "leftover"],
    ["unlisted", { picks: { ...target, "edit-leftover": "unlisted" } }, "unlisted-part"],
    ["no change", { picks: target, nouls: { "edit-cap-label": 0 } }, "no-construction"],
    ["no text", { picks: { ...target, "edit-label-text": "none" } }, "missing-value"],
    // "None of these" on a color or a size argument is a value the request does not state.
    [
      "no color",
      {
        changes: ["color"],
        picks: { ...target, "edit-color-role": "background", "edit-color-hue": "none" },
      },
      "missing-value",
    ],
    [
      "no size role",
      { changes: ["size"], picks: { ...target, "edit-size-role": "none" } },
      "missing-value",
    ],
  ] as const) {
    const h = await elementEditHarness(script);
    const outcome = await h.run();
    expect(outcome.next, name).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
        repair: { id: "use-pi-for-uncovered", params: { reason } },
      },
    });
    expect(h.mutate, name).not.toHaveBeenCalled();
  }
  // The user's "nothing" on a tied review settles it: the classifier's "unsupported" next step is not read.
  const settled = await elementEditHarness({
    picks: {
      ...target,
      "review1-leftover": { tie: [/^Nothing/u, /^A part of the request that is not listed/u] },
      "review1-next": "unsupported",
    },
  });
  const coverage = await settled.run();
  expect(coverage.pending).toMatchObject({ state: { kind: "tie", question: "review1-leftover" } });
  expect((await settled.answer(coverage, { option: "none" })).next).toEqual({ kind: "done" });
  expect(settled.mutate).toHaveBeenCalledTimes(1);
  // A part the user names as not done still refuses.
  const named = await elementEditHarness({
    picks: {
      ...target,
      "review1-leftover": { tie: [/^Nothing/u, /^A part of the request that is not listed/u] },
    },
  });
  const part = await named.run();
  expect((await named.answer(part, { option: "unlisted" })).next).toMatchObject({
    kind: "refused",
    diagnostic: { code: "KST_CLASSIFIER_REQUEST_UNCOVERED" },
  });
  expect(named.mutate).not.toHaveBeenCalled();
  // A capability classifier cannot place is the user's yes or no.
  const h = await elementEditHarness({ picks: target, nouls: { "edit-cap-label": 0.5 } });
  const asked = await h.run();
  expect(asked.pending).toMatchObject({
    question: "Which did you mean for the text change?",
    state: { kind: "tie", question: "edit-cap-label" },
  });
  expect(optionsOf(asked)).toEqual([
    { key: "yes", label: "Change the text" },
    { key: "no", label: "Leave the text as it is" },
  ]);
  expect((await h.answer(asked, { option: "yes" })).next).toEqual({ kind: "done" });
  expect(h.mutate).toHaveBeenCalledTimes(1);
});

// Several targets: the trigger, one yes/no per candidate with the
// count, the table that reads them and the user's form. A target chosen that way has its own
// questions, which name it. The settled changes of two or three are reviewed once together
// and saved as one change set.
const GO = 'make the heading and the button say "Go"';
const H1 = /The thing: the element "Projects" <h1> /u;
const BUTTON = /The thing: the element "Save" <button> /u;
const H2 = /The thing: the element <h2> /u;
const LI = /The thing: the element "Row label" <li> /u;
const MAIN = /The thing: the element [^\n]*<main> /u;
const H1_LABEL = '"Projects" <h1> in App (src/app.tsx)';
const BUTTON_LABEL = '"Save" <button> in App (src/app.tsx)';
const LI_LABEL = '"Row label" <li> in App (src/app.tsx)';
/** A request classifier says changes more than one thing: `said` are its candidate answers, `count` its count. */
const severalHarness = (
  said: readonly (readonly [RegExp, number])[],
  count: ScriptedPick,
  more: Parameters<typeof elementEditHarness>[0] = {},
) =>
  elementEditHarness({
    message: GO,
    nouls: { "edit-several": 1 },
    said,
    ...more,
    picks: { "edit-count": count, "edit-label-site": "content", ...more.picks },
  });
/** A chosen target's round: every capability's membership and arguments under its key, with no leftover check. */
const roundOf = (key: string) => EDIT_ROUND_IDS.slice(1, -1).map((id) => `${key}-${id}`);
/** The candidate key a chosen target's questions were sent under. */
const keyOf = (
  h: { readonly requests: readonly Record<string, { readonly instructions: string }>[] },
  thing: RegExp,
): string => {
  const asked = h.requests
    .flatMap((questions) => Object.entries(questions))
    .find(([id, question]) => id.endsWith("-edit-cap-label") && thing.test(question.instructions));
  if (asked === undefined) throw new Error(`no capability question about ${String(thing)}`);
  return asked[0].slice(0, -"-edit-cap-label".length);
};
/** What every question of a chosen target ends with. */
const ABOUT_ONE =
  "\nThis question is about one existing thing alone, whatever else the latest request names: answer what the request asks of this thing.\nThe thing: ";
/** The form that asks which things change: its switches by label, and the labels of those switched on. */
const switchesOf = (asked: ClassifierTurnOutcome) => {
  const form = asked.pending!.form;
  if (form.kind !== "input" || form.step !== "targets")
    throw new Error(`${asked.summary}: not the form of things to change`);
  const label = (key: string) => form.optionLabels.find((entry) => entry.option === key)!.label;
  return {
    keys: form.definition.nodes[1]!.options,
    labels: form.definition.nodes[1]!.options.map(label),
    on: (form.values as { targets: string[] }).targets.map(label),
    key: (wanted: string) => form.optionLabels.find((entry) => entry.label === wanted)!.option,
  };
};
const traceOf = (outcome: ClassifierTurnOutcome) =>
  outcome.trace as { selected?: string[]; interpretations?: string[] };
const leaves = (reason: string, detail: string) => ({
  kind: "refused",
  diagnostic: {
    code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
    message: expect.stringContaining(detail),
    repair: { id: "use-pi-for-uncovered", params: { reason, part: null } },
  },
});
/** A text change of an element as a change set's entry. */
const says = (target: unknown, value: string, scope?: "all") => ({
  kind: "nf-edit",
  nfEdit: {
    operations: [{ kind: "jsx.content.set", target, content: text(value) }],
    ...(scope === undefined ? {} : { scope }),
  },
});
/** A probability of yes for each decided answer, for `readEditTargets` rows. */
const ANSWERED = { yes: 0.9, tie: 0.5, no: 0.1 } as const;
const REVIEW_SET_IDS = ["review1-leftover", "review1-next", "review1-unasked"];
/** The review of a set the user picked in the form: no unasked question. */
const REVIEW_PICKED_IDS = ["review1-leftover", "review1-next"];

test("the table reads the count and the candidate answers top to bottom, and the first row that matches decides", () => {
  const rows = (...answers: readonly (readonly [string, "yes" | "no" | "tie", ...string[]])[]) =>
    answers.map(([key, answer, ...within]) => ({ key, answer, yes: ANSWERED[answer], within }));
  // More than three leaves the classifier before anything else is read.
  expect(readEditTargets("more", rows(["a", "yes"], ["b", "tie"]))).toEqual({
    kind: "leave",
    why: "too-many",
  });
  expect(readEditTargets("more", rows(["a", "no"]))).toEqual({ kind: "leave", why: "too-many" });
  // No yes and no unsure answer is nothing to offer, whatever the count.
  for (const count of [1, 2, 3, "unsure"] as const)
    expect(readEditTargets(count, rows(["a", "no"], ["b", "no"]))).toEqual({
      kind: "leave",
      why: "none",
    });
  // As many yes answers as the count, none unsure, none inside another: the targets, in the candidates' order.
  expect(readEditTargets(1, rows(["a", "no"], ["b", "yes"]))).toEqual({
    kind: "targets",
    targets: ["b"],
  });
  expect(readEditTargets(2, rows(["a", "yes"], ["b", "no"], ["c", "yes", "b"]))).toEqual({
    kind: "targets",
    targets: ["a", "c"],
  });
  expect(readEditTargets(3, rows(["a", "yes"], ["b", "yes"], ["c", "yes"]))).toEqual({
    kind: "targets",
    targets: ["a", "b", "c"],
  });
  // Anything else is the user's: a count that disagrees, one target inside another, an unsure candidate or count.
  expect(readEditTargets(2, rows(["a", "yes"], ["b", "no"]))).toEqual({
    kind: "ask",
    offered: ["a"],
    on: ["a"],
  });
  expect(readEditTargets(1, rows(["a", "yes"], ["b", "yes"]))).toEqual({
    kind: "ask",
    offered: ["a", "b"],
    on: ["a", "b"],
  });
  // A yes answer that holds another starts switched off; an unsure one inside it does not count.
  expect(readEditTargets(2, rows(["a", "yes"], ["b", "yes", "a"]))).toEqual({
    kind: "ask",
    offered: ["a", "b"],
    on: ["b"],
  });
  expect(readEditTargets(1, rows(["a", "yes"], ["b", "tie", "a"]))).toEqual({
    kind: "ask",
    offered: ["a", "b"],
    on: ["a"],
  });
  // More than three innermost yes answers start with none on, and every one is listed.
  expect(
    readEditTargets(
      3,
      rows(
        ["a", "yes"],
        ["b", "yes", "a"],
        ["c", "yes", "a"],
        ["d", "yes", "a"],
        ["e", "yes", "a"],
      ),
    ),
  ).toEqual({ kind: "ask", offered: ["a", "b", "c", "d", "e"], on: [] });
  expect(readEditTargets(1, rows(["a", "yes"], ["b", "tie"]))).toEqual({
    kind: "ask",
    offered: ["a", "b"],
    on: ["a"],
  });
  expect(readEditTargets(1, rows(["a", "tie"]))).toEqual({ kind: "ask", offered: ["a"], on: [] });
  expect(readEditTargets("unsure", rows(["a", "yes"], ["b", "yes"]))).toEqual({
    kind: "ask",
    offered: ["a", "b"],
    on: ["a", "b"],
  });
});

test("the count is read with the innermost answers first, and the form lists the answers as given", () => {
  /** A candidate's answer at probability `yes`, held by `within`. */
  const row = (key: string, yes: number, ...within: string[]) => ({
    key,
    answer: yes >= 0.575 ? ("yes" as const) : yes > 0.425 ? ("tie" as const) : ("no" as const),
    yes,
    within,
  });
  // "The Cookie Settings title red and the Save button bigger": yes on both, on the cards that hold
  // them, and unsure on the page around the title. Each container is answered no higher than what
  // it holds (the footer as high as its button), so the containers drop and the count agrees.
  const named = [
    row("page", 0.5),
    row("card", 0.9, "page"),
    row("title", 0.95, "card", "page"),
    row("footer", 0.94),
    row("button", 0.94, "footer"),
  ];
  expect(readEditTargets(2, named)).toEqual({ kind: "targets", targets: ["title", "button"] });
  // A count the innermost answers do not match asks, with every container listed.
  expect(readEditTargets(3, named)).toEqual({
    kind: "ask",
    offered: ["page", "card", "title", "footer", "button"],
    on: ["title", "button"],
  });
  // "Hide the card's header and make the Submit button blue": the header is answered higher than
  // its title, so it stays and the form, which lists it, is asked.
  const header = [row("header", 0.96), row("title", 0.93, "header"), row("button", 0.97)];
  expect(readEditTargets(2, header)).toEqual({
    kind: "ask",
    offered: ["header", "title", "button"],
    on: ["title", "button"],
  });
  // A container kept by the guard that holds a page folded into its collection is still a
  // container: <main> at 0.95 around the page at 0.9 does not save beside the collection.
  expect(
    readEditTargets(2, [
      row("main", 0.95),
      { ...row("page", 0.9, "main"), shows: ["col0"] },
      row("col0", 0.97),
    ]),
  ).toEqual({ kind: "ask", offered: ["main", "page", "col0"], on: ["page", "col0"] });
  // A count of one reads no container out: row 5 asks the classifier's own target question.
  expect(readEditTargets(1, [row("card", 0.9), row("title", 0.95, "card")])).toEqual({
    kind: "ask",
    offered: ["card", "title"],
    on: ["title"],
  });
  // The card the user picked on the page is meant ("make this blue and the Save button bigger"):
  // it never drops for the title inside it.
  expect(
    readEditTargets(2, [
      { ...row("card", 0.9), picked: true },
      row("title", 0.95, "card"),
      row("button", 0.97),
    ]),
  ).toEqual({ kind: "ask", offered: ["card", "title", "button"], on: ["title", "button"] });
});

test("on two or three targets a tied candidate asks: the Notifications title the request names is not read out beside a spurious yes, wherever the titles sit", () => {
  /** A candidate's answer at probability `yes`, held by `within`. */
  const row = (key: string, yes: number, ...within: string[]) => ({
    key,
    answer: yes >= 0.575 ? ("yes" as const) : yes > 0.425 ? ("tie" as const) : ("no" as const),
    yes,
    within,
  });
  const ask = (offered: string[], on: string[]) => ({ kind: "ask", offered, on });
  // "Make the Notifications title red and the Submit button bigger", with the Team Members title
  // answered yes (0.62) and the Notifications title unsure (0.55). In separate cards answered no:
  expect(
    readEditTargets(2, [
      row("team-card", 0.2),
      row("team-title", 0.62, "team-card"),
      row("notifications-card", 0.1),
      row("notifications-title", 0.55, "notifications-card"),
      row("submit", 0.9),
    ]),
  ).toEqual(ask(["team-title", "notifications-title", "submit"], ["team-title", "submit"]));
  // On a page answered yes around all three:
  expect(
    readEditTargets(2, [
      row("page", 0.8),
      row("team-title", 0.62, "page"),
      row("notifications-title", 0.55, "page"),
      row("submit", 0.9, "page"),
    ]),
  ).toEqual(ask(["page", "team-title", "notifications-title", "submit"], ["team-title", "submit"]));
  // In the Notifications card answered yes:
  expect(
    readEditTargets(2, [
      row("notifications-card", 0.62),
      row("notifications-title", 0.55, "notifications-card"),
      row("submit", 0.9),
    ]),
  ).toEqual(
    ask(["notifications-card", "notifications-title", "submit"], ["notifications-card", "submit"]),
  );
  // In one section answered yes (0.6) around both titles, which drops for the Team Members title
  // and holds no other yes answer: reading the tie as no here would save the wrong title.
  expect(
    readEditTargets(2, [
      row("section", 0.6),
      row("team-title", 0.62, "section"),
      row("notifications-title", 0.55, "section"),
      row("submit", 0.9),
    ]),
  ).toEqual(
    ask(["section", "team-title", "notifications-title", "submit"], ["team-title", "submit"]),
  );
});

test("whether more than one thing changes is asked on its own before the target question is built; a tie is the user's yes or no", async () => {
  const several = await severalHarness(
    [
      [H1, 1],
      [BUTTON, 1],
    ],
    "two",
  );
  const outcome = await several.run();
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    `Changed ${H1_LABEL}: text: "Go"; ${BUTTON_LABEL}: text: "Go"`,
  ]);
  expect(several.sent()[1]).toEqual(["edit-several"]);
  // The target question, the request's own capabilities and its leftover check are never built for it.
  expect(several.states[1]).not.toHaveProperty("changes");
  expect(
    several
      .sent()
      .flat()
      .some((id) => id === "edit-target" || id.startsWith("edit-cap-") || id === "edit-leftover"),
  ).toBe(false);
  expect(several.sets()).toEqual([
    [says(several.handle("<h1>"), "Go"), says(several.handle("<button"), "Go")],
  ]);
  // The classifier cannot tell: the user says how many. "One" goes on to the target, "more than one" to the candidates.
  const script = {
    message: GO,
    said: [
      [H1, 1],
      [BUTTON, 1],
    ],
    picks: {
      "edit-count": "two",
      "edit-label-site": "content",
      "edit-target": { tie: [/JSX element <h1> /u, /JSX element <button> /u] },
    },
  } as const;
  const unsure = await elementEditHarness({ ...script, nouls: { "edit-several": 0.5 } });
  const asked = await unsure.run();
  expect(asked.pending).toMatchObject({
    question: "Which did you mean for how many things to change?",
    state: { kind: "tie", question: "edit-several" },
  });
  expect(optionsOf(asked)).toEqual([
    { key: "yes", label: "More than one thing" },
    { key: "no", label: "One thing" },
  ]);
  expect(unsure.sent()).toHaveLength(2);
  const yes = await unsure.answer(asked, { option: "yes" });
  expect(yes.next, yes.summary).toEqual({ kind: "done" });
  expect(traceOf(yes).selected).toEqual([H1_LABEL, BUTTON_LABEL]);
  const one = await elementEditHarness({ ...script, nouls: { "edit-several": 0.5 } });
  expect((await one.answer(await one.run(), { option: "no" })).pending).toMatchObject({
    form: { kind: "input", step: "targets" },
    state: { kind: "edit-targets" },
  });
  expect(one.sent().at(-1)).toEqual(EDIT_ROUND_IDS);
  expect(one.mutate).not.toHaveBeenCalled();
});

test("each candidate is its own yes/no question beside the count; answers that agree choose the targets in the candidates' order", async () => {
  const two = await severalHarness(
    [
      [BUTTON, 1],
      [H1, 1],
    ],
    "two",
  );
  const outcome = await two.run();
  // Every element, in the facts' order, then the count: one request here.
  const ids = two.sent()[2]!;
  expect(ids.at(-1)).toBe("edit-count");
  expect(ids.slice(0, -1)).toEqual(ids.slice(0, -1).map((_, index) => `edit-candidate-e${index}`));
  const asked = Object.values(two.requests[2]!);
  const candidate = asked.find((question) => H1.test(question.instructions))!;
  expect(candidate.type).toBe("noul");
  expect(
    candidate.instructions.endsWith(
      `The thing: the element ${H1_LABEL}, written as:\n<h1>Projects</h1>`,
    ),
  ).toBe(true);
  // Elements the single path reaches only through the component question are candidates too.
  for (const opening of ["<main>", "<h2>", "<li>", "<span>", "<em>", "<strong>"])
    expect(
      asked.some((question) => question.instructions.includes(`${opening} in `)),
      opening,
    ).toBe(true);
  expect(two.requests[2]!["edit-count"]).toMatchObject({ type: "choice" });
  expect(Object.keys(two.requests[2]!["edit-count"]!.criteria!)).toEqual([
    "one",
    "two",
    "three",
    "more",
  ]);
  // Each target then has its own round, in the candidates' order, and the follow-up its element needs.
  const [heading, button] = [keyOf(two, H1), keyOf(two, BUTTON)];
  // Then one review of the combined result.
  expect(two.sent().slice(3)).toEqual([
    roundOf(heading),
    roundOf(button),
    [`${button}-edit-label-site`],
    REVIEW_SET_IDS,
  ]);
  expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
  expect(traceOf(outcome)).toMatchObject({
    selected: [H1_LABEL, BUTTON_LABEL],
    interpretations: [
      `change ${H1_LABEL}`,
      '  text: "Go"',
      `change ${BUTTON_LABEL}`,
      '  text: "Go"',
    ],
  });
  expect(two.states.at(-1)).toMatchObject({
    built: [`change ${H1_LABEL}`, '  text: "Go"', `change ${BUTTON_LABEL}`, '  text: "Go"'],
  });
  // The two changes are one change set, the element edits in the candidates' order.
  expect(two.sets()).toEqual([[says(two.handle("<h1>"), "Go"), says(two.handle("<button"), "Go")]]);

  // One yes and a count of one is the single path on that candidate: no form, and no target question.
  // Its questions carry its key and name it; the request's leftover check is still asked.
  const one = await severalHarness([[H1, 1]], "one");
  const single = await one.run();
  expect([single.next, single.summary]).toEqual([
    { kind: "done" },
    `Changed ${H1_LABEL}: text: "Go"`,
  ]);
  expect(one.sent().slice(3)).toEqual([
    [...roundOf(keyOf(one, H1)), "edit-leftover"],
    ["review1-leftover", "review1-next"],
  ]);
  expect(one.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [{ kind: "jsx.content.set", target: one.handle("<h1>"), content: text("Go") }],
      },
      undefined,
    ],
  ]);
});

test("a count of more than three, and candidates that are all no, leave the classifier", async () => {
  // More than three is decided before anything is asked of the user, whatever the candidates say.
  for (const said of [
    [
      [H1, 1],
      [BUTTON, 1],
    ],
    [
      [H1, 1],
      [BUTTON, 0.5],
    ],
    [],
  ] as const) {
    const many = await severalHarness(said, "more");
    const outcome = await many.run();
    expect(outcome.next).toMatchObject(
      leaves(
        "several-targets",
        "the request asks to change more than 3 things, and the classifier changes at most 3 per request; nothing was saved",
      ),
    );
    expect(outcome.pending).toBeUndefined();
    expect(many.mutate).not.toHaveBeenCalled();
  }
  // Nothing to offer: no yes and no unsure answer.
  const none = await severalHarness([], "two");
  const outcome = await none.run();
  expect(outcome.next).toMatchObject(
    leaves(
      "no-target",
      "the request names no collection, no template instance and no element of this program that the classifier can change; nothing was saved",
    ),
  );
  expect(outcome.pending).toBeUndefined();
});

test("answers that disagree, look-alikes, a container beside its inner element and any unsure answer ask the user in a form of switches", async () => {
  const MAIN_LABEL = /^"Projects Save \{…\}[^"]*" <main> in App \(src\/app\.tsx\)$/u;
  const EM = /The thing: the element "Twice text" <em> /u;
  const EM_LABEL = '"Twice text" <em> in Twice (src/parts.tsx)';
  const TWICE = /The thing: the element <Twice> in App /u;
  const TWICE_LABELS = [1, 2].map(
    (nth) =>
      `<Twice> in App (src/app.tsx), the ${nth === 1 ? "1st" : "2nd"} of 2 alike in source order`,
  );
  const STRONG = /The thing: the element "Looped text" <strong> /u;
  const STRONG_LABEL = '"Looped text" <strong> in Looped (src/parts.tsx)';
  const LOOPED = /The thing: the element <Looped> in App /u;
  const FOR = /The thing: the element [^\n]*<For> in App [^\n]*the 2nd of 2 alike/u;
  // Every candidate answered yes or unsure is listed; the form starts with the yes answers that hold
  // no other yes answer, or with none when more than three of those remain.
  for (const [name, said, count, listed, on] of [
    [
      "a container and its inner element",
      [
        [MAIN, 1],
        [H1, 1],
      ],
      "two",
      [MAIN_LABEL, H1_LABEL],
      [H1_LABEL],
    ],
    // A component used in one place: its elements are inside that use and what holds it.
    [
      "a component's one use and its element",
      [
        [MAIN, 1],
        [FOR, 1],
        [LOOPED, 1],
        [STRONG, 1],
      ],
      "two",
      [
        MAIN_LABEL,
        expect.stringMatching(/<For> in App/u),
        "<Looped> in App (src/app.tsx)",
        STRONG_LABEL,
      ],
      [STRONG_LABEL],
    ],
    // Used in two places, no one use holds its elements.
    [
      "a component's two uses and its element",
      [
        [TWICE, 1],
        [EM, 1],
      ],
      "two",
      [...TWICE_LABELS, EM_LABEL],
      [...TWICE_LABELS, EM_LABEL],
    ],
  ] as const) {
    const h = await severalHarness(said, count);
    const asked = await h.run();
    expect(asked.next, name).toEqual({ kind: "pending" });
    const switches = switchesOf(asked);
    expect(switches.labels, name).toEqual([
      ...listed.map((label) => (label instanceof RegExp ? expect.stringMatching(label) : label)),
      "Something not listed",
    ]);
    expect(switches.on, name).toEqual(on);
    expect(h.mutate, name).not.toHaveBeenCalled();
  }
  // An element is never inside itself, even when its component's one use is written inside it:
  // its yes and a count of one choose it, with no form.
  const recursive = await severalHarness(
    [[/The thing: the element "Node\{…\}" <section> /u, 1]],
    "one",
    { files: RECURSIVE_FILES },
  );
  const chosen = await recursive.run();
  expect(chosen.pending?.form, chosen.summary).not.toMatchObject({ step: "targets" });
  expect(
    recursive
      .sent()
      .flat()
      .some((id) => id.endsWith("-edit-cap-label")),
  ).toBe(true);
  // Two yes answers and a count of one ask the single path's target question first. Its pick
  // stands only when it accounts for every innermost yes answer: a target question names one
  // thing, so it cannot say that the request names a second. The answers recorded live for
  // "change the label of the Open tasks count card ... and make the footer smaller" (mx-2).
  const second = await severalHarness(
    [
      [H1, 0.92],
      [BUTTON, 0.62],
    ],
    {
      weights: [
        ["one", 0.67],
        ["two", 0.33],
      ],
    },
    {
      picks: {
        "edit-target": {
          weights: [
            [/^JSX element <h1> /u, 0.81],
            [/^JSX element <button> /u, 0.14],
            ["none", 0.05],
          ],
        },
      },
    },
  );
  const both = await second.run();
  expect(second.sent()[3]![0]).toBe("edit-target");
  expect(switchesOf(both)).toMatchObject({
    labels: [H1_LABEL, BUTTON_LABEL, "Something not listed"],
    on: [H1_LABEL, BUTTON_LABEL],
  });
  expect(second.mutate).not.toHaveBeenCalled();
  // A container answered yes holds the element picked, which stands; the container picked holds
  // a yes answer, which is the user's form.
  const held = await severalHarness(
    [
      [MAIN, 1],
      [H1, 1],
    ],
    "one",
    { picks: { "edit-target": /^JSX element <h1> /u } },
  );
  expect((await held.run()).summary).toBe(`Changed ${H1_LABEL}: text: "Go"`);
  const holding = await severalHarness(
    [
      [MAIN, 1],
      [H1, 1],
    ],
    "one",
    { picks: { "edit-target": /^JSX element [^\n]*<main> /u } },
  );
  expect(switchesOf(await holding.run()).on).toEqual([H1_LABEL]);
  expect(holding.mutate).not.toHaveBeenCalled();
  // A tied answer the pick does not account for is the user's form too, switched off: a near-yes
  // second target read as a tie is otherwise dropped. mx-2 live: the footer at 0.57 beside the
  // count card at 0.92 saved the card alone.
  const tied = await severalHarness(
    [
      [H1, 0.92],
      [BUTTON, 0.57],
    ],
    "one",
    { picks: { "edit-target": /^JSX element <h1> /u } },
  );
  const listed = await tied.run();
  expect(switchesOf(listed)).toMatchObject({
    labels: [H1_LABEL, BUTTON_LABEL, "Something not listed"],
    on: [H1_LABEL],
  });
  expect(tied.mutate).not.toHaveBeenCalled();
  // A tied answer that holds the pick, or one inside it, is the pick's: it stands.
  const tiedHolder = await severalHarness(
    [
      [MAIN, 0.5],
      [H1, 1],
    ],
    "one",
    { picks: { "edit-target": /^JSX element <h1> /u } },
  );
  expect((await tiedHolder.run()).summary).toBe(`Changed ${H1_LABEL}: text: "Go"`);
  // The <main> picked stands and goes on to its own change, which its content refuses.
  const tiedInside = await severalHarness(
    [
      [MAIN, 1],
      [H1, 0.5],
    ],
    "one",
    { picks: { "edit-target": /^JSX element [^\n]*<main> /u } },
  );
  expect((await tiedInside.run()).next).toMatchObject(
    leaves("unsupported-target", "does not apply to the element"),
  );
  // An unsure candidate is listed switched off, even when the yes answers and the count agree.
  const h = await severalHarness(
    [
      [H1, 1],
      [BUTTON, 0.5],
    ],
    "two",
  );
  const asked = await h.run();
  expect(asked.summary).toBe("Asked: what to change");
  expect(switchesOf(asked)).toMatchObject({
    labels: [H1_LABEL, BUTTON_LABEL, "Something not listed"],
    on: [H1_LABEL],
  });
  const keys = switchesOf(asked).keys;
  // One `input` form of one multi-choice field; its state names what it offered.
  expect(asked.pending).toEqual({
    question: "Which of these does the request change? Switch on one to 3.",
    form: {
      kind: "input",
      step: "targets",
      definition: {
        wrapped: false,
        nodes: [
          { kind: "object", parent: -1, name: "", required: true, options: [], optionKinds: [] },
          {
            kind: "multi-choice",
            parent: 0,
            name: "targets",
            required: true,
            options: keys,
            optionKinds: ["string", "string", "string"],
          },
        ],
      },
      labels: [{ path: "targets", label: "Things to change" }],
      optionLabels: [
        { path: "targets", option: keys[0], label: H1_LABEL },
        { path: "targets", option: keys[1], label: BUTTON_LABEL },
        { path: "targets", option: "not-listed", label: "Something not listed" },
      ],
      values: { targets: [keys[0]] },
    },
    state: {
      format: 6,
      kind: "edit-targets",
      request: GO,
      fingerprint: expect.objectContaining({
        head: expect.any(String),
        draft: "clean",
        catalog: expect.any(String),
      }),
      decisions: expect.objectContaining({ "edit-several": expect.anything() }),
      offered: keys.slice(0, 2),
      editGraph: false,
    },
  });
  // The strict protocol decoder takes it as it is.
  expect(ownHelmClassifierPendingV2(JSON.parse(JSON.stringify(asked.pending)))).toEqual(
    JSON.parse(JSON.stringify(asked.pending)),
  );
});

// The focused round: a heading beside a button that holds an icon. "Make the heading and the
// Save button say Go" answers yes for the heading, the button and the icon inside it.
const FOCUS_FILES = [
  {
    path: "src/app.tsx",
    source: `export function App() {
  return <main>
    <h1>Projects</h1>
    <button title="Save project"><svg class="size-4" />Save</button>
  </main>;
}
`,
  },
];
const ICON = /The thing: the element <svg> /u;
const FOCUS_BUTTON = /The thing: the element "Save" <button> /u;
/** The heading, the button and the icon answered yes, the button higher than the icon: the answers as given ask the form. */
const FOCUS_SAID = [
  [H1, 1],
  [FOCUS_BUTTON, 1],
  [ICON, 0.9],
] as const;
/** The candidate keys of the focus fixture's heading, button and icon, read from a run's candidate questions. */
const focusKeys = async () => {
  const probe = await severalHarness(FOCUS_SAID, "two", { files: FOCUS_FILES });
  await probe.run();
  const key = (thing: RegExp) => {
    const id = probe.requests
      .flatMap((questions) => Object.entries(questions))
      .find(
        ([id, question]) => id.startsWith("edit-candidate-") && thing.test(question.instructions),
      )?.[0];
    if (id === undefined) throw new Error(`no candidate question about ${String(thing)}`);
    return id.slice("edit-candidate-".length);
  };
  return { h1: key(H1), button: key(FOCUS_BUTTON), icon: key(ICON) };
};
/** The focused requests a harness sent. */
const focusRequests = (h: { readonly sent: () => string[][] }) =>
  h.sent().filter((ids) => ids.some((id) => id.startsWith("edit-focus-")));
/** A pending question without the answers it records: the focused answers are recorded beside the others. */
const shownForm = (outcome: ClassifierTurnOutcome) => {
  const { decisions: _decisions, ...state } = outcome.pending!.state as Record<string, JsonValue>;
  return { ...outcome.pending!, state };
};
/** The targets whose own capability rounds were asked, in the order asked. */
const roundsAsked = (h: { readonly sent: () => string[][] }) => [
  ...new Set(
    h
      .sent()
      .flat()
      .flatMap((id) => /^(.+)-edit-cap-label$/u.exec(id)?.[1] ?? []),
  ),
];

test("the focused round settles a nested conflict before the targets form: the button that holds the icon is saved", async () => {
  const keys = await focusKeys();
  const h = await severalHarness(FOCUS_SAID, "two", {
    files: FOCUS_FILES,
    about: [{ thing: FOCUS_BUTTON, changes: { label: 1 }, picks: { "edit-label-site": "p0" } }],
    picks: {
      [`edit-focus-${keys.h1}`]: keys.h1,
      [`edit-focus-${keys.icon}`]: {
        weights: [
          [keys.button, 0.98],
          [keys.icon, 0.01],
          ["none", 0.01],
        ],
      },
    },
  });
  const outcome = await h.run();
  // One request, one Choice per innermost listed thing: the thing, then the listed things that hold it.
  expect(focusRequests(h)).toEqual([[`edit-focus-${keys.h1}`, `edit-focus-${keys.icon}`]]);
  const focused = h.requests.find((questions) => `edit-focus-${keys.icon}` in questions)!;
  const icon = focused[`edit-focus-${keys.icon}`]!;
  expect(icon.type).toBe("choice");
  expect(Object.keys(icon.criteria!)).toEqual([keys.icon, keys.button, "none"]);
  expect(icon.criteria![keys.icon]).toMatch(/^the element <svg> in App \(src\/app\.tsx\)$/u);
  expect(icon.criteria![keys.button]).toBe(
    `the element "Save" <button> in App (src/app.tsx), which holds the <svg>`,
  );
  expect(icon.criteria!.none).toBe("None of these: the request changes none of them itself");
  expect(Object.keys(focused[`edit-focus-${keys.h1}`]!.criteria!)).toEqual([keys.h1, "none"]);
  // The request carries the focused questions alone, and no question names an id.
  for (const question of Object.values(focused)) {
    expect(question.instructions).not.toMatch(/edit-|\be\d+\b/u);
    for (const text of Object.values(question.criteria!))
      expect(text).not.toMatch(/edit-|\be\d+\b/u);
  }
  expect(roundsAsked(h)).toEqual([keys.h1, keys.button]);
  // The button's text the request changes is its title: the button is saved, not its icon.
  expect(h.mutate).toHaveBeenCalledTimes(1);
  expect(outcome.summary).toContain('"Save" <button>');
  expect(outcome.summary).not.toContain("<svg>");
});

test("a focused tie, picks that disagree with the count, and a holder picked below 0.6 leave the user's targets form unchanged", async () => {
  const keys = await focusKeys();
  const base = await severalHarness(FOCUS_SAID, "two", { files: FOCUS_FILES });
  const form = await base.run();
  expect(switchesOf(form)).toMatchObject({ on: [H1_LABEL, expect.stringContaining("<svg>")] });
  const iconId = `edit-focus-${keys.icon}`;
  const h1Id = `edit-focus-${keys.h1}`;
  for (const [name, picks] of [
    [
      "tie",
      {
        [h1Id]: keys.h1,
        [iconId]: {
          tie: [new RegExp(`^the element <svg> `, "u"), /^the element "Save" <button> /u],
        },
      },
    ],
    // One thing chosen where the count says two.
    ["too few", { [h1Id]: keys.h1, [iconId]: "none" }],
    ["none at all", { [h1Id]: "none", [iconId]: "none" }],
    // mx-4: a holder chosen over the thing it holds at 0.59 is the user's.
    [
      "holder at 0.59",
      {
        [h1Id]: keys.h1,
        [iconId]: {
          weights: [
            [keys.button, 0.59],
            [keys.icon, 0.3],
            ["none", 0.11],
          ],
        },
      },
    ],
  ] as const) {
    const h = await severalHarness(FOCUS_SAID, "two", {
      files: FOCUS_FILES,
      picks: picks as Record<string, ScriptedPick>,
    });
    const asked = await h.run();
    expect(focusRequests(h), name).toHaveLength(1);
    expect(shownForm(asked), name).toEqual(shownForm(form));
    expect(roundsAsked(h), name).toEqual([]);
    expect(h.mutate, name).not.toHaveBeenCalled();
  }
  // ct-1: the holder at 0.98 settles; mx-4's innermost thing at 0.55 needs no bar and settles too.
  for (const [weights, chosen] of [
    [
      [
        [keys.button, 0.98],
        [keys.icon, 0.02],
      ],
      keys.button,
    ],
    [
      [
        [keys.icon, 0.55],
        [keys.button, 0.3],
        ["none", 0.15],
      ],
      keys.icon,
    ],
  ] as const) {
    const h = await severalHarness(FOCUS_SAID, "two", {
      files: FOCUS_FILES,
      picks: { [h1Id]: keys.h1, [iconId]: { weights } },
    });
    const outcome = await h.run();
    expect(outcome.pending?.form, chosen).not.toMatchObject({ step: "targets" });
    expect(roundsAsked(h), chosen).toEqual([keys.h1, chosen]);
  }
});

test("the focused round runs at most once per request, only where the targets form would be asked, and within the request limits", async () => {
  const keys = await focusKeys();
  // Answers that settle the targets ask no focused round.
  const settled = await severalHarness(
    [
      [H1, 1],
      [FOCUS_BUTTON, 1],
    ],
    "two",
    { files: FOCUS_FILES },
  );
  await settled.run();
  expect(focusRequests(settled)).toEqual([]);
  expect(roundsAsked(settled)).toEqual([keys.h1, keys.button]);
  // A tied count is no count to settle on: the form is asked as it was.
  const unsure = await severalHarness(
    FOCUS_SAID,
    { tie: [/^Two/u, /^Three/u] },
    { files: FOCUS_FILES },
  );
  expect((await unsure.run()).summary).toBe("Asked: what to change");
  expect(focusRequests(unsure)).toEqual([]);
  // An unsettled round is asked once, and the form's answer asks neither it nor the candidates again.
  const once = await severalHarness(FOCUS_SAID, "two", { files: FOCUS_FILES });
  const asked = await once.run();
  expect(focusRequests(once)).toHaveLength(1);
  const before = once.sent().length;
  await once.answer(asked, { value: { targets: [keys.h1, keys.button] } });
  expect(focusRequests({ sent: () => once.sent().slice(before) })).toEqual([]);
  expect(
    once
      .sent()
      .slice(before)
      .flat()
      .some((id) => id.startsWith("edit-candidate-")),
  ).toBe(false);
  // Questions that do not fit one request are not asked: the form stands.
  const split = await severalHarness(FOCUS_SAID, "two", {
    files: FOCUS_FILES,
    limits: { maxQuestionsPerRequest: 1 },
    picks: {
      [`edit-focus-${keys.h1}`]: keys.h1,
      [`edit-focus-${keys.icon}`]: keys.button,
    },
  });
  expect((await split.run()).summary).toBe("Asked: what to change");
  expect(focusRequests(split)).toEqual([]);
});

test("row 5's form asks no focused round: a focused none would drop the second target the cross-check keeps", async () => {
  const keys = await focusKeys();
  // The pick is the heading; the icon, a second innermost yes, asks row 5's form. Focused answers
  // that would choose the heading alone are never asked.
  const h = await severalHarness(
    [
      [H1, 0.92],
      [ICON, 0.62],
    ],
    "one",
    {
      files: FOCUS_FILES,
      picks: {
        "edit-target": /^JSX element <h1> /u,
        [`edit-focus-${keys.h1}`]: keys.h1,
        [`edit-focus-${keys.icon}`]: "none",
      },
    },
  );
  const asked = await h.run();
  expect(switchesOf(asked).on).toEqual([H1_LABEL, expect.stringContaining("<svg>")]);
  expect(focusRequests(h)).toEqual([]);
  expect(h.mutate).not.toHaveBeenCalled();
});

test("a settled focused round's targets carry into every later question: resuming one asks no focused round", async () => {
  const keys = await focusKeys();
  const h = await severalHarness(FOCUS_SAID, "two", {
    files: FOCUS_FILES,
    // The button's text change ties: the user is asked after the round settles.
    about: [{ thing: FOCUS_BUTTON, changes: { label: 0.5 }, picks: { "edit-label-site": "p0" } }],
    picks: { [`edit-focus-${keys.h1}`]: keys.h1, [`edit-focus-${keys.icon}`]: keys.button },
  });
  const asked = await h.run();
  expect(focusRequests(h)).toHaveLength(1);
  expect(asked.pending!.state).toMatchObject({
    kind: "tie",
    question: `${keys.button}-edit-cap-label`,
    editTargets: [keys.h1, keys.button],
  });
  const before = h.sent().length;
  const done = await h.answer(asked, { option: "yes" });
  expect(focusRequests({ sent: () => h.sent().slice(before) })).toEqual([]);
  expect(done.next, done.summary).toEqual({ kind: "done" });
  expect(h.mutate).toHaveBeenCalledTimes(1);
});

test("with no one to answer, a focused round that does not settle leaves as the form did; one that settles saves", async () => {
  const keys = await focusKeys();
  const run = {
    route: "classifier-then-agent",
    mode: "generation",
    generation: {
      kind: "generate",
      origin: "application",
      instructions: "run",
      runLine: "The run cannot ask.",
    },
  } as const;
  const unsettled = await severalHarness(FOCUS_SAID, "two", { files: FOCUS_FILES });
  const handed = await unsettled.run(run);
  expect(focusRequests(unsettled)).toHaveLength(1);
  expect(handed.next).toMatchObject({ kind: "handoff" });
  expect(unsettled.mutate).not.toHaveBeenCalled();
  const settled = await severalHarness(FOCUS_SAID, "two", {
    files: FOCUS_FILES,
    picks: { [`edit-focus-${keys.h1}`]: keys.h1, [`edit-focus-${keys.icon}`]: keys.button },
  });
  await settled.run(run);
  expect(roundsAsked(settled)).toEqual([keys.h1, keys.button]);
});

test("the focused round's questions and reading: holds, nesting, page picks, missing answers and candidate order", () => {
  /** Candidates by key: `within` the elements holding it, `shows` the collections an instance shows or declares. */
  const byKey = new Map<string, EditFocusCandidate>(
    (
      [
        ["col0", "collection", [], []],
        ["col1", "collection", [], []],
        ["i:a", "instance", [], ["col0", "col1"]],
        ["e1", "element", [], []],
        ["e2", "element", ["e1"], []],
        ["e3", "element", ["e1"], []],
        ["e4", "element", [], []],
        ["e9", "element", [], []],
      ] as const
    ).map(([key, kind, within, shows]) => [
      key,
      {
        key,
        kind,
        thing: `the thing ${key}`,
        short: `the ${key}`,
        within,
        shows,
      },
    ]),
  );
  const order = [...byKey.keys()];
  const choice = (weights: Readonly<Record<string, number>>): ClassifierAnswer => {
    const top = Object.entries(weights).sort((left, right) => right[1] - left[1])[0]!;
    return { type: "choice", choice: top[0], confidence: top[1], probabilities: weights };
  };
  const read = (
    listed: readonly string[],
    answers: Readonly<Record<string, Readonly<Record<string, number>>>>,
    count: number,
    selected: readonly string[] = [],
  ) => {
    const groups = editFocusGroups(byKey, listed)!;
    return readEditFocus(
      groups,
      new Map(Object.entries(answers).map(([id, weights]) => [id, choice(weights)])),
      CLASSIFIER_TIE_RULE,
      count,
      byKey,
      order,
      new Set(selected),
    );
  };
  // An instance says it shows a collection, one it holds a place of or one it only declares.
  const [shown, declared] = editFocusGroups(byKey, ["col0", "col1", "i:a"])!;
  expect([shown!.members, declared!.members]).toEqual([
    ["col0", "i:a"],
    ["col1", "i:a"],
  ]);
  expect(editFocusQuestion(byKey, shown!).criteria["i:a"]).toBe(
    "the thing i:a, which shows the col0",
  );
  expect(editFocusQuestion(byKey, declared!).criteria["i:a"]).toBe(
    "the thing i:a, which shows the col1",
  );
  // A collection and the instance that shows it, picked from two questions, are nested.
  expect(
    read(
      ["col0", "col1", "i:a"],
      { "edit-focus-col0": { col0: 0.9 }, "edit-focus-col1": { "i:a": 0.9 } },
      2,
    ),
  ).toEqual({ kind: "unsettled" });
  // A card holding two titles picked beside one of them is nested.
  expect(
    read(["e1", "e2", "e3"], { "edit-focus-e2": { e2: 0.9 }, "edit-focus-e3": { e1: 0.9 } }, 2),
  ).toEqual({ kind: "unsettled" });
  // Settled targets come in candidate order, whatever the questions' order.
  expect(
    read(["e9", "e4"], { "edit-focus-e9": { e9: 0.9 }, "edit-focus-e4": { e4: 0.9 } }, 2),
  ).toEqual({ kind: "settled", targets: ["e4", "e9"] });
  // A pick inside a thing the user picked on the page, which was not chosen, is the user's.
  const title = { "edit-focus-e2": { e2: 0.9 } };
  expect(read(["e1", "e2"], title, 1)).toEqual({ kind: "settled", targets: ["e2"] });
  expect(read(["e1", "e2"], title, 1, ["e1"])).toEqual({ kind: "unsettled" });
  // A missing answer leaves the form.
  expect(read(["e1", "e2"], {}, 1)).toEqual({ kind: "unsettled" });
  // A listed value has no question, and neither does a thing that holds a listed thing only
  // through one it does not hold: the form is asked as it is.
  expect(editFocusGroups(byKey, ["e4", "d0"])).toBeUndefined();
  const loose = new Map(byKey).set("i:a", { ...byKey.get("i:a")!, within: ["e4"] });
  expect(editFocusGroups(loose, ["col0", "i:a", "e4"])).toBeUndefined();
});

test("the form's picks are the targets: one runs the single path on it, two or three are the chosen set, and a resumed turn asks neither the classifier nor the user again", async () => {
  const h = await severalHarness(
    [
      [H1, 0.5],
      [BUTTON, 0.5],
      [LI, 0.5],
    ],
    "two",
  );
  const asked = await h.run();
  const { key } = switchesOf(asked);
  expect(switchesOf(asked).on).toEqual([]);
  const before = h.sent().length;
  // One pick: the target is fixed, and neither the trigger nor the target question is asked.
  const li = key(LI_LABEL);
  const one = await h.answer(asked, { value: { targets: [li] } });
  expect(one.next, one.summary).toEqual({ kind: "pending" });
  expect(h.sent().slice(before)).toEqual([
    [...roundOf(li), "edit-leftover"],
    ["review1-leftover", "review1-next"],
  ]);
  // A later question of the turn keeps the pick, so its answer resumes on the same target and asks the classifier nothing.
  expect(one.pending).toMatchObject({
    state: { kind: "element-scope", request: GO, target: li, editTargets: [li] },
  });
  const all = await h.answer(one, { option: "all" });
  expect([all.next, all.summary]).toEqual([{ kind: "done" }, `Changed ${LI_LABEL}: text: "Go"`]);
  expect(h.sent()).toHaveLength(before + 2);
  expect(h.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [{ kind: "jsx.content.set", target: h.handle("<li>"), content: text("Go") }],
        scope: "all",
      },
      undefined,
    ],
  ]);

  // Two picks, in the form's order whatever order the answer gives them. Each is asked its own
  // round; the element under <For> then asks the user whether every place changes.
  const heading = key(H1_LABEL);
  const two = await h.answer(asked, { value: { targets: [li, heading] } });
  expect(h.sent().slice(before + 2)).toEqual([roundOf(heading), roundOf(li), REVIEW_PICKED_IDS]);
  expect(traceOf(two).selected).toEqual([H1_LABEL, LI_LABEL]);
  expect(two.pending).toMatchObject({
    question:
      `The element ${LI_LABEL} appears in more than one place. This change (text: "Go") applies to every place it appears. Change all, or leave it? ` +
      "Leaving it makes none of the request's other changes either.",
    form: {
      options: [
        { key: "all", label: "Change all" },
        { key: "leave", label: "Leave it and change nothing" },
      ],
    },
    state: {
      kind: "element-scope",
      request: GO,
      target: li,
      editTargets: [heading, li],
      editPicked: true,
    },
  });
  // The answer resumes on the same two things and asks the classifier nothing.
  const sentBefore = h.sent().length;
  const changed = await h.answer(two, { option: "all" });
  expect([changed.next, changed.summary]).toEqual([
    { kind: "done" },
    `Changed ${H1_LABEL}: text: "Go"; ${LI_LABEL}: text: "Go"`,
  ]);
  expect(h.sent()).toHaveLength(sentBefore);
  expect(h.sets().at(-1)).toEqual([
    says(h.handle("<h1>"), "Go"),
    says(h.handle("<li>"), "Go", "all"),
  ]);
  // Leaving one of them as it is drops the whole request.
  const left = await h.answer(two, { option: "leave" });
  expect([left.next, left.summary]).toEqual([
    { kind: "done" },
    "Left the element as it is; none of the request's changes was made",
  ]);
  expect(h.mutate).toHaveBeenCalledTimes(2);
  const three = await h.answer(asked, { value: { targets: [heading, key(BUTTON_LABEL), li] } });
  expect(three.pending).toMatchObject({
    state: { kind: "element-scope", target: li, editTargets: [heading, key(BUTTON_LABEL), li] },
  });
  expect((await h.answer(three, { option: "all" })).next).toEqual({ kind: "done" });
  expect(h.sets().at(-1)).toEqual([
    says(h.handle("<h1>"), "Go"),
    says(h.handle("<button"), "Go"),
    says(h.handle("<li>"), "Go", "all"),
  ]);
  // Cancel drops the question; a saved head that moved since it was asked does not resume.
  expect((await h.answer(asked, { cancel: true })).next).toEqual({ kind: "done", dropped: true });
  (h.observed as { basis: unknown }).basis = {
    ...basis,
    snapshot: { ...basis.snapshot, revision: 4 },
  };
  expect((await h.answer(asked, { value: { targets: [key(H1_LABEL)] } })).next).toMatchObject({
    kind: "refused",
    diagnostic: { code: "KST_CLASSIFIER_QUESTION_STALE", repair: { params: { changed: "head" } } },
  });
});

test("the form's check takes one to three things; something not listed leaves the classifier, alone or beside a pick", async () => {
  const h = await severalHarness(
    [
      [H1, 1],
      [BUTTON, 1],
      [H2, 1],
      [LI, 1],
    ],
    "two",
  );
  const asked = await h.run();
  const { keys } = switchesOf(asked);
  expect(keys).toHaveLength(5);
  const check = (targets: JsonValue) => checkClassifierFormValue(asked.pending!, { targets });
  expect(check([])).toEqual([{ path: ["targets"], expected: "at least one thing to change" }]);
  expect(check(keys.slice(0, 4))).toEqual([
    { path: ["targets"], expected: "at most 3 things to change in one request" },
  ]);
  expect(check([keys[0]!, "e99"])).toEqual([
    { path: ["targets"], expected: "only the things this form lists" },
  ]);
  expect(checkClassifierFormValue(asked.pending!, { other: [] })).toEqual([
    { path: ["targets"], expected: "only the things this form lists" },
  ]);
  for (const passes of [
    keys.slice(0, 1),
    keys.slice(0, 3),
    ["not-listed"],
    [keys[0]!, "not-listed"],
    [...keys.slice(0, 3), "not-listed"],
  ])
    expect(check(passes), passes.join()).toEqual([]);
  // The controller reads the same check: an answer the host did not check does not resume.
  expect((await h.answer(asked, { value: { targets: [] } })).next).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_QUESTION_STALE",
      repair: { params: { changed: "unreadable" } },
    },
  });
  expect((await h.answer(asked, { option: keys[0]! })).next).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_QUESTION_STALE",
      repair: { params: { changed: "unreadable" } },
    },
  });

  const unlisted =
    "the request changes something that is not among the collections, template instances and elements the classifier can change; nothing was saved";
  for (const targets of [
    ["not-listed"],
    [keys[0]!, "not-listed"],
    [keys[0]!, keys[1]!, "not-listed"],
  ]) {
    const outcome = await h.answer(asked, { value: { targets } });
    expect(outcome.next, targets.join()).toMatchObject(leaves("no-target", unlisted));
    expect(outcome.pending, targets.join()).toBeUndefined();
    // Pi receives the request the form was asked for, not the answer's text.
    const handed = await h.answer(
      asked,
      { value: { targets } },
      { route: "classifier-then-agent" },
    );
    expect(handed.next, targets.join()).toMatchObject({
      kind: "handoff",
      prompt: expect.stringContaining(`Original request (verbatim):\n\`\`\`\n${GO}\n\`\`\`\n`),
    });
    expect((handed.next as { prompt: string }).prompt, targets.join()).toContain(unlisted);
  }
  expect(h.mutate).not.toHaveBeenCalled();
});

test("a typed reply to the form switches on the things it names and shows the form again; it never proceeds on its own", async () => {
  // The script's picks are read at each request: the reply's turn says the message answers the question.
  const picks: Record<string, ScriptedPick> = { "edit-count": "two" };
  const h = await elementEditHarness({
    message: GO,
    nouls: { "edit-several": 1 },
    picks,
    said: [
      [H1, 1],
      [BUTTON, 0.5],
      [H2, 0.5],
      [/listed thing: "Save" <button> /u, 1],
      [/listed thing: <h2> /u, 1],
    ],
  });
  const asked = await h.run();
  expect(switchesOf(asked).on).toEqual([H1_LABEL]);
  picks.q1 = "answer";
  const before = h.sent().length;
  const reply = (message: string, pending = asked) =>
    h.run({
      message,
      pending: { turnId: "classifier_element", request: GO, pending: pending.pending! },
    });
  const again = await reply("the save button and the count");
  expect([again.next, again.summary]).toEqual([
    { kind: "pending" },
    "Asked again: Which of these does the request change? Switch on one to 3.",
  ]);
  // One yes/no per listed thing, by its label; "something not listed" is not the classifier's to switch.
  const { keys } = switchesOf(asked);
  expect(h.sent().slice(before + 1)).toEqual([
    keys.slice(0, -1).map((key) => `form-target-${key}`),
  ]);
  expect(h.requests.at(-1)![`form-target-${keys[1]}`]).toEqual({
    type: "noul",
    instructions: `Does the latest message say that the request changes this listed thing: ${BUTTON_LABEL}?`,
  });
  expect(h.requests[before]!.answer!.criteria).toEqual({
    "edit-form": "The message says which of the listed things to change",
  });
  // The switches it names are on and the others off, the one classifier had switched on included.
  expect(switchesOf(again)).toMatchObject({
    labels: switchesOf(asked).labels,
    on: [BUTTON_LABEL, "<h2> in App (src/app.tsx)"],
  });
  expect(again.pending).toEqual({
    ...asked.pending!,
    form: { ...asked.pending!.form, values: { targets: [keys[1], keys[2]] } },
  });
  expect(h.mutate).not.toHaveBeenCalled();
  // The form shown again is answered like the first.
  const picked = await h.answer(again, { value: { targets: [keys[1]!, keys[2]!] } });
  expect(traceOf(picked).selected).toEqual([BUTTON_LABEL, "<h2> in App (src/app.tsx)"]);
  // A reply that names none of them says so and leaves the switches as they were, the classifier's own included.
  for (const [said, note] of [
    [[], "The reply names none of the listed things; set the switches directly."],
    // A thing classifier cannot tell the reply names is said too.
    [
      [[/listed thing: "Save" <button> /u, 0.5]],
      `Could not decide whether the reply names ${BUTTON_LABEL}; set the switches directly.`,
    ],
  ] as const) {
    const silentPicks: Record<string, ScriptedPick> = { "edit-count": "two" };
    const silent = await elementEditHarness({
      message: GO,
      nouls: { "edit-several": 1 },
      picks: silentPicks,
      said: [[H1, 1], [BUTTON, 0.5], ...said],
    });
    const first = await silent.run();
    silentPicks.q1 = "answer";
    const shown = await silent.run({
      message: "yes, those",
      pending: { turnId: "classifier_element", request: GO, pending: first.pending! },
    });
    expect(shown.pending, note).toEqual({ ...first.pending!, note });
    expect(switchesOf(shown).on, note).toEqual([H1_LABEL]);
  }
  // Named beside one it cannot tell: the named one is switched on, and the note says which it could not tell.
  const mixedPicks: Record<string, ScriptedPick> = { "edit-count": "two" };
  const mixed = await elementEditHarness({
    message: GO,
    nouls: { "edit-several": 1 },
    picks: mixedPicks,
    said: [
      [H1, 0.5],
      [BUTTON, 0.5],
      [/listed thing: "Save" <button> /u, 1],
      [/listed thing: "Projects" <h1> /u, 0.5],
    ],
  });
  const open = await mixed.run();
  mixedPicks.q1 = "answer";
  const partly = await mixed.run({
    message: "the button, maybe the title",
    pending: { turnId: "classifier_element", request: GO, pending: open.pending! },
  });
  expect(switchesOf(partly).on).toEqual([BUTTON_LABEL]);
  expect(partly.pending!.note).toBe(
    `Could not decide whether the reply names ${H1_LABEL}; set the switches directly.`,
  );
});

// Two or three chosen things: each has its own round, whose questions
// name it and whose ids carry its candidate key.
const RECOLOR = {
  "edit-color-role": "text",
  "edit-color-hue": "red",
  "edit-color-shade": "mid",
} as const;
const BUTTON_SOURCE = '<button title="Save project">Save</button>';

test("each of several targets is asked its own questions, which name it: an argument both share is each one's own, and different changes stay with their targets", async () => {
  // "Red" for both: one request per target, and each target's own answer.
  const both = await severalHarness(
    [
      [H1, 1],
      [BUTTON, 1],
    ],
    "two",
    { message: "make the heading and the button red", changes: ["color"], picks: RECOLOR },
  );
  const line = "text color: red, mid (class text-red-500)";
  const recolored = await both.run();
  expect([recolored.next, recolored.summary]).toEqual([
    { kind: "done" },
    `Changed ${H1_LABEL}: ${line}; ${BUTTON_LABEL}: ${line}`,
  ]);
  const [heading, button] = [keyOf(both, H1), keyOf(both, BUTTON)];
  expect(both.sent().slice(3)).toEqual([roundOf(heading), roundOf(button), REVIEW_SET_IDS]);
  expect(both.sets()).toEqual([
    [
      {
        kind: "nf-edit",
        nfEdit: { operations: [property(both.handle("<h1>"), "class", "text-red-500")] },
      },
      {
        kind: "nf-edit",
        nfEdit: { operations: [property(both.handle("<button"), "class", "text-red-500")] },
      },
    ],
  ]);

  // Different changes: the title's color and the button's text. Every question of a target ends by naming it.
  const h = await severalHarness(
    [
      [H1, 1],
      [BUTTON, 1],
    ],
    "two",
    {
      message: 'make the title red and the button say "Go"',
      changes: ["color", "label"],
      about: [
        { thing: H1, changes: { color: 1 } },
        { thing: BUTTON, changes: { label: 1 } },
      ],
      picks: RECOLOR,
    },
  );
  const outcome = await h.run();
  expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
  const [first, second, follow] = [h.requests[3]!, h.requests[4]!, h.requests[5]!];
  expect(Object.keys(follow)).toEqual([`${button}-edit-label-site`]);
  const [aboutHeading, aboutButton] = [
    `${ABOUT_ONE}the element ${H1_LABEL}, written as:\n<h1>Projects</h1>`,
    `${ABOUT_ONE}the element ${BUTTON_LABEL}, written as:\n${BUTTON_SOURCE}`,
  ];
  expect(Object.keys(first)).toContain(`${heading}-edit-color-hue`);
  expect(Object.keys(second)).toContain(`${button}-edit-cap-label`);
  // A follow-up about the element is its target's question too.
  for (const [questions, about] of [
    [first, aboutHeading],
    [second, aboutButton],
    [follow, aboutButton],
  ] as const) {
    for (const question of Object.values(questions))
      expect(question.instructions.endsWith(about), question.instructions).toBe(true);
  }
  // Neither round asks the request's leftover check: each target's list leaves the other's part over.
  expect(h.sent().flat()).not.toContain("edit-leftover");
  expect(h.sets()).toEqual([
    [
      {
        kind: "nf-edit",
        nfEdit: { operations: [property(h.handle("<h1>"), "class", "text-red-500")] },
      },
      says(h.handle("<button"), "Go"),
    ],
  ]);
  expect(traceOf(outcome).interpretations).toEqual([
    `change ${H1_LABEL}`,
    `  ${line}`,
    `change ${BUTTON_LABEL}`,
    '  text: "Go"',
  ]);
  // The review's own questions name no one thing.
  expect(
    Object.values(h.requests.at(-1)!).some((question) =>
      question.instructions.includes("The thing: "),
    ),
  ).toBe(false);
});

test("every target is checked before the user is asked about one: a target classifier cannot change, or one the request does not change, ends the request with no question", async () => {
  // The heading's change is the user's to confirm; the count's text is not a single literal, so the classifier cannot set it.
  const unsure = [{ thing: H1, changes: { label: 0.5 } }];
  const h = await severalHarness(
    [
      [H1, 1],
      [H2, 1],
    ],
    "two",
    { about: unsure },
  );
  const outcome = await h.run();
  expect(outcome.next).toMatchObject(
    leaves("unsupported-target", "does not apply to the element <h2> in App (src/app.tsx)"),
  );
  expect(outcome.pending).toBeUndefined();
  // Both targets were asked their rounds before that.
  expect(h.sent().slice(3)).toEqual([roundOf(keyOf(h, H1)), roundOf(keyOf(h, H2))]);
  expect(h.mutate).not.toHaveBeenCalled();
  // A target the request asks no change of ends it the same way, and names the target.
  const idle = await severalHarness(
    [
      [H1, 1],
      [BUTTON, 1],
    ],
    "two",
    { about: [...unsure, { thing: BUTTON, changes: {} }] },
  );
  const nothing = await idle.run();
  expect(nothing.next).toMatchObject(
    leaves(
      "no-construction",
      `the request asks for none of the changes classifier can make to an element (${BUTTON_LABEL}); nothing was saved`,
    ),
  );
  expect(nothing.pending).toBeUndefined();
  expect(idle.mutate).not.toHaveBeenCalled();
  // With every target changeable the question is asked, naming its target, and its answer goes on.
  const asks = await severalHarness(
    [
      [H1, 1],
      [BUTTON, 1],
    ],
    "two",
    { about: unsure },
  );
  const asked = await asks.run();
  const heading = keyOf(asks, H1);
  expect(asked.pending).toMatchObject({
    question: `Which did you mean for the text change (${H1_LABEL})?`,
    state: {
      format: 6,
      kind: "tie",
      question: `${heading}-edit-cap-label`,
      editTargets: [heading, keyOf(asks, BUTTON)],
    },
  });
  expect(asks.mutate).not.toHaveBeenCalled();
  expect((await asks.answer(asked, { option: "yes" })).next).toEqual({ kind: "done" });
  expect(asks.sets()).toEqual([
    [says(asks.handle("<h1>"), "Go"), says(asks.handle("<button"), "Go")],
  ]);
  // The user's no leaves that target without a change, which ends the request.
  expect((await asks.answer(asked, { option: "no" })).next).toMatchObject(
    leaves("no-construction", `(${H1_LABEL}); nothing was saved`),
  );
  expect(asks.mutate).toHaveBeenCalledTimes(1);
});

test("a turn that asks the user between two targets resumes with each target's own answers; changed targets or a moved head do not resume", async () => {
  const site = { tie: [/^The text written inside the element/u, /^The property title/u] };
  const h = await severalHarness(
    [
      [H1, 1],
      [BUTTON, 1],
    ],
    "two",
    {
      message: 'make the heading say "Go" and the button say "Stop"',
      about: [
        { thing: H1, picks: { "edit-label-text": "s0" } },
        { thing: BUTTON, picks: { "edit-label-text": "s1", "edit-label-site": site } },
      ],
    },
  );
  const asked = await h.run();
  const [heading, button] = [keyOf(h, H1), keyOf(h, BUTTON)];
  expect(asked.pending).toMatchObject({
    question: `Which did you mean for the text to change (${BUTTON_LABEL})?`,
    state: {
      format: 6,
      kind: "tie",
      question: `${button}-edit-label-site`,
      editTargets: [heading, button],
    },
  });
  expect(h.mutate).not.toHaveBeenCalled();
  const before = h.sent().length;
  const answered = await h.answer(asked, { option: "p0" });
  expect(answered.next, answered.summary).toEqual({ kind: "done" });
  // Of the classifier only the review is asked: the heading keeps its text, the button its own and the user's pick.
  expect(h.sent().slice(before)).toEqual([REVIEW_SET_IDS]);
  expect(h.sets()).toEqual([
    [
      says(h.handle("<h1>"), "Go"),
      { kind: "nf-edit", nfEdit: { operations: [property(h.handle("<button"), "title", "Stop")] } },
    ],
  ]);
  // Targets that are no longer this program's things do not resume.
  const stale = {
    ...asked,
    pending: {
      ...asked.pending!,
      state: {
        ...(asked.pending!.state as Record<string, JsonValue>),
        editTargets: [heading, "e99"],
      },
    },
  };
  expect((await h.answer(stale, { option: "p0" })).next).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_QUESTION_STALE",
      repair: { params: { changed: "unreadable" } },
    },
  });
  // Nor does a saved head that moved since the question.
  (h.observed as { basis: unknown }).basis = {
    ...basis,
    snapshot: { ...basis.snapshot, revision: 4 },
  };
  expect((await h.answer(asked, { option: "p0" })).next).toMatchObject({
    kind: "refused",
    diagnostic: { code: "KST_CLASSIFIER_QUESTION_STALE", repair: { params: { changed: "head" } } },
  });
  expect(h.mutate).toHaveBeenCalledTimes(1);
});

test("every target's settled capabilities are read before the first question: a value one lacks, or a shape it cannot take, leaves the classifier unasked", async () => {
  // The title's color is the user's to confirm; so is the button's, and the button's size names no direction.
  const h = await severalHarness(BOTH, "two", {
    message: "make the title and the button red, and the button a different size",
    picks: RECOLOR,
    about: [
      { thing: H1, changes: { color: 0.5 } },
      {
        thing: BUTTON,
        changes: { color: 0.5, size: 1 },
        picks: { "edit-size-role": "text", "edit-size-direction": "none" },
      },
    ],
  });
  const outcome = await h.run();
  expect(outcome.next).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
      message: expect.stringContaining(`(${BUTTON_LABEL})`),
      repair: { params: { reason: "missing-value" } },
    },
  });
  expect(outcome.pending).toBeUndefined();
  // A capability already settled that the element cannot take is seen the same way: the count's text is not one literal.
  const shaped = await severalHarness(
    [
      [H1, 1],
      [H2, 1],
    ],
    "two",
    {
      message: 'make the title red and the count red and say "Go"',
      picks: RECOLOR,
      about: [
        { thing: H1, changes: { color: 0.5 } },
        { thing: H2, changes: { color: 0.5, label: 1 } },
      ],
    },
  );
  const stopped = await shaped.run();
  expect(stopped.next).toMatchObject(
    leaves("unsupported-target", "does not apply to the element <h2> in App (src/app.tsx)"),
  );
  expect(stopped.pending).toBeUndefined();
});

test("a tied setting reads as no beside a colour or size answered yes on a catalog component, and a tied text change when the request states no new text; any other tie asks", async () => {
  const target = { "edit-target": /JSX element <h1> /u };
  const RED_LINE = "text color: red, mid (class text-red-500)";
  const files = [
    {
      path: "src/app.tsx",
      source: `import { Button } from "karst/catalog";
export function App() {
  return <main>
    <Button>Submit</Button>
    <Button>Publish</Button>
    <button>Send</button>
  </main>;
}
`,
    },
  ] as unknown as ElementFiles;
  // "Make the Submit button red and disabled": the setting change is unsure, and the catalog
  // Button's colour, answered yes, writes its variant prop. The colour saves; nothing is asked.
  const redAndDisabled = (picks: Readonly<Record<string, ScriptedPick>>) => ({
    files,
    message: "make the Submit button red and disabled",
    changes: ["color"] as const,
    nouls: { "edit-cap-prop": 0.5 },
    picks: { ...picks, ...RECOLOR },
  });
  const catalog = await elementEditHarness(
    redAndDisabled({ "edit-target": /JSX element <Button> [^\n]*\n?[^\n]*>Submit</u }),
  );
  const colored = await catalog.run();
  expect([colored.next, colored.summary]).toEqual([
    { kind: "done" },
    `Changed "Submit" <Button> in App (src/app.tsx): ${RED_LINE}`,
  ]);
  expect(catalog.mutate).toHaveBeenCalledTimes(1);
  // A plain <button> with the same answers asks: the rule reads only a catalog component.
  const plain = await elementEditHarness(
    redAndDisabled({ "edit-target": /JSX element <button> /u }),
  );
  const asked = await plain.run();
  expect(asked.pending).toMatchObject({ state: { kind: "tie", question: "edit-cap-prop" } });
  expect(plain.mutate).not.toHaveBeenCalled();
  // The same on one of several targets, whose round reads on past a tie: two catalog Buttons save,
  // an <h1> beside a <button> asks.
  const thing = (label: string) => new RegExp(`The thing: the element "${label}" <Button> `, "u");
  const buttons = await severalHarness(
    [
      [thing("Submit"), 1],
      [thing("Publish"), 1],
    ],
    "two",
    {
      files,
      message: "make the Submit and Publish buttons red",
      changes: ["color"],
      picks: RECOLOR,
      about: [{ thing: thing("Submit"), changes: { color: 1, prop: 0.5 } }],
    },
  );
  const both = await buttons.run();
  expect(both.next).toEqual({ kind: "done" });
  expect(buttons.mutate).toHaveBeenCalledTimes(1);
  const html = await severalHarness(BOTH, "two", {
    message: "make the heading and the button red",
    changes: ["color"],
    picks: RECOLOR,
    about: [{ thing: H1, changes: { color: 1, prop: 0.5 } }],
  });
  const heading = await html.run();
  expect(heading.pending).toMatchObject({
    state: { kind: "tie", question: `${keyOf(html, H1)}-edit-cap-prop` },
  });
  expect(html.mutate).not.toHaveBeenCalled();
  // An unsure text change whose new text the request does not state: a yes could only refuse.
  const unstated = await elementEditHarness({
    message: "make the heading red",
    changes: ["color"],
    nouls: { "edit-cap-label": 0.5 },
    picks: { ...target, ...RECOLOR, "edit-label-text": "none" },
  });
  const recolored = await unstated.run();
  expect([recolored.next, recolored.summary]).toEqual([
    { kind: "done" },
    `Changed ${H1_LABEL}: ${RED_LINE}`,
  ]);
  // The same on one of several targets.
  const text = await severalHarness(BOTH, "two", {
    message: "make the heading and the button red",
    changes: ["color"],
    picks: RECOLOR,
    about: [{ thing: H1, changes: { color: 1, label: 0.5 }, picks: { "edit-label-text": "none" } }],
  });
  const red = await text.run();
  expect([red.next, red.summary]).toEqual([
    { kind: "done" },
    `Changed ${H1_LABEL}: ${RED_LINE}; ${BUTTON_LABEL}: ${RED_LINE}`,
  ]);
  // Any other tie is still the user's yes or no: a setting with a stated number and no colour or
  // size answered yes, a text change whose text is stated, a setting on a catalog Button beside a
  // colour that is itself tied, and a colour whose role is "none of these" (an outline, say) beside a size.
  for (const [name, script, question] of [
    [
      "setting",
      {
        message: 'make the heading say "Go" and show 5',
        nouls: { "edit-cap-prop": 0.5 },
        picks: { ...target, "edit-prop-number": "n0" },
      },
      "edit-cap-prop",
    ],
    [
      "text",
      {
        message: 'make the heading red and say "Go"',
        changes: ["color"],
        nouls: { "edit-cap-label": 0.5 },
        picks: { ...target, ...RECOLOR },
      },
      "edit-cap-label",
    ],
    [
      "tied colour",
      {
        files,
        message: "make the Submit button red",
        nouls: { "edit-cap-label": 0, "edit-cap-prop": 0.5, "edit-cap-color": 0.5 },
        picks: { "edit-target": /JSX element <Button> [^\n]*\n?[^\n]*>Submit</u, ...RECOLOR },
      },
      "edit-cap-prop",
    ],
    [
      "colour none",
      {
        message: "make the heading bigger with an outline",
        changes: ["size"],
        nouls: { "edit-cap-color": 0.5 },
        picks: {
          ...target,
          "edit-color-role": "none",
          "edit-size-role": "text",
          "edit-size-direction": "bigger",
          "edit-size-amount": "one",
        },
      },
      "edit-cap-color",
    ],
  ] as const) {
    const h = await elementEditHarness(script);
    const asked = await h.run();
    expect(asked.pending, name).toMatchObject({ state: { kind: "tie", question } });
    expect(h.mutate, name).not.toHaveBeenCalled();
  }
});

test("a setting answered none, or one that repeats a colour or size change of the same element, is dropped and the other changes save; a real setting is kept; a lone setting answered none ends the request", async () => {
  const files = [
    {
      path: "src/app.tsx",
      source: `import { Button } from "karst/catalog";
export function App() {
  return <main>
    <Button>Submit</Button>
    <h1>Projects</h1>
  </main>;
}
`,
    },
  ] as unknown as ElementFiles;
  const SUBMIT = /JSX element <Button> [^\n]*\n?[^\n]*>Submit</u;
  const SUBMIT_LABEL = '"Submit" <Button> in App (src/app.tsx)';
  const RED = "text color: red, mid (class text-red-500)";
  const BIGGER = "text size: 1 step bigger (class text-lg)";
  const HIDE = "hide (class hidden)";
  const beside = {
    color: { changes: ["color", "prop"], picks: RECOLOR, line: RED },
    size: { changes: ["size", "prop"], picks: sized("text"), line: BIGGER },
    visibility: {
      changes: ["visibility", "prop"],
      picks: { "edit-visibility-way": "hide" },
      line: HIDE,
    },
  } as const;
  const run = async (
    kind: keyof typeof beside,
    setting: ScriptedPick,
    message = "change the Submit button",
  ) => {
    const h = await elementEditHarness({
      files,
      message,
      changes: beside[kind].changes,
      picks: { "edit-target": SUBMIT, ...beside[kind].picks, "edit-prop-value": setting },
    });
    return { h, outcome: await h.run() };
  };
  // None of these beside a colour, a size or hiding: the setting is dropped.
  for (const kind of ["color", "size", "visibility"] as const) {
    const { h, outcome } = await run(kind, "none");
    expect([outcome.next, outcome.summary], kind).toEqual([
      { kind: "done" },
      `Changed ${SUBMIT_LABEL}: ${beside[kind].line}`,
    ]);
    expect(h.mutate, kind).toHaveBeenCalledTimes(1);
  }
  // A variant beside a colour, a size beside a size: the colour or size change already says it.
  for (const [kind, setting] of [
    ["color", /^variant = "destructive"/u],
    ["size", /^size = "lg"/u],
  ] as const) {
    const { outcome } = await run(kind, setting);
    expect([outcome.next, outcome.summary], kind).toEqual([
      { kind: "done" },
      `Changed ${SUBMIT_LABEL}: ${beside[kind].line}`,
    ]);
  }
  // A real setting beside a colour or hiding is kept.
  for (const kind of ["color", "visibility"] as const) {
    const { outcome } = await run(kind, /^disabled = true/u);
    expect([outcome.next, outcome.summary], kind).toEqual([
      { kind: "done" },
      `Changed ${SUBMIT_LABEL}: disabled: true, ${beside[kind].line}`,
    ]);
  }
  // A variant beside a size, a size beside a colour: no repeat of the other change, kept.
  for (const [kind, setting, line] of [
    ["size", /^variant = "destructive"/u, 'variant: "destructive"'],
    ["color", /^size = "lg"/u, 'size: "lg"'],
  ] as const) {
    const { outcome } = await run(kind, setting);
    expect([outcome.next, outcome.summary], kind).toEqual([
      { kind: "done" },
      `Changed ${SUBMIT_LABEL}: ${line}, ${beside[kind].line}`,
    ]);
  }
  // A variant or size the request's words name is asked for itself, beside a colour or size too:
  // it composes, or the other change refuses on it. A long request's last word counts too, past
  // the spans the questions list.
  for (const message of [
    "make the Submit button text bigger and the button large",
    "make the Submit button text bigger, size lg",
    `make the Submit button text bigger (${Array.from({ length: 160 }, (_, at) => `w${at}`).join(" ")}) and the button large`,
  ]) {
    const { outcome } = await run("size", /^size = "lg"/u, message);
    expect([outcome.next, outcome.summary], message).toEqual([
      { kind: "done" },
      `Changed ${SUBMIT_LABEL}: size: "lg", ${BIGGER}`,
    ]);
  }
  const destructive = await run(
    "color",
    /^variant = "destructive"/u,
    "make the Submit button red and the destructive variant",
  );
  expect(destructive.outcome.next).toMatchObject(
    leaves(
      "unsupported-target",
      'the color change does not apply to the element "Submit" <Button> in App (src/app.tsx): another change of the same request alters what it would write',
    ),
  );
  expect(destructive.h.mutate).not.toHaveBeenCalled();
  // None of these beside a text change ends the request: it names a setting the question did
  // not list ("full width"), which no colour, size or hiding repeats.
  const width = await elementEditHarness({
    files,
    message: 'rename the Submit button "Send" and make it full width',
    changes: ["label", "prop"],
    picks: { "edit-target": SUBMIT, "edit-label-text": /Send/u, "edit-prop-value": "none" },
  });
  expect((await width.run()).next).toMatchObject(
    leaves("unsupported-target", `does not apply to the element ${SUBMIT_LABEL}`),
  );
  expect(width.mutate).not.toHaveBeenCalled();
  // A lone setting answered none ends the request, as before: nothing else would be saved.
  const lone = await elementEditHarness({
    files,
    message: "make the Submit button disabled",
    changes: ["prop"],
    picks: { "edit-target": SUBMIT, "edit-prop-value": "none" },
  });
  const ended = await lone.run();
  expect(ended.next).toMatchObject(
    leaves("unsupported-target", `does not apply to the element ${SUBMIT_LABEL}`),
  );
  expect(lone.mutate).not.toHaveBeenCalled();
  // On one of several targets: the Button's setting answered none is dropped, and both save.
  const thing = (label: string, tag: string) =>
    new RegExp(`The thing: the element "${label}" <${tag}> `, "u");
  const several = await severalHarness(
    [
      [thing("Submit", "Button"), 1],
      [thing("Projects", "h1"), 1],
    ],
    "two",
    {
      files,
      message: "make the Submit button and the Projects heading red",
      changes: ["color"],
      picks: { ...RECOLOR, "edit-prop-value": "none" },
      about: [{ thing: thing("Submit", "Button"), changes: { color: 1, prop: 1 } }],
    },
  );
  const both = await several.run();
  expect([both.next, both.summary]).toEqual([
    { kind: "done" },
    `Changed ${SUBMIT_LABEL}: ${RED}; "Projects" <h1> in App (src/app.tsx): ${RED}`,
  ]);
});

test("a colour of no background, text or border that names no colour or one of a catalog component's variants, beside a setting answered yes, reads as no and the setting question sets the variant", async () => {
  const files = [
    {
      path: "src/app.tsx",
      source: `import { Button } from "karst/catalog";
export function App() {
  return <main>
    <Button>Submit</Button>
  </main>;
}
`,
    },
  ] as unknown as ElementFiles;
  const SUBMIT = /JSX element <Button> [^\n]*\n?[^\n]*>Submit</u;
  const SUBMIT_LABEL = '"Submit" <Button> in App (src/app.tsx)';
  const BIGGER = "text size: 1 step bigger (class text-lg)";
  // "outline": the colour answered yes, its part and its colour "none of these".
  const outline = await elementEditHarness({
    files,
    message: "make the Submit button outline and bigger",
    changes: ["color", "size", "prop"],
    picks: {
      "edit-target": SUBMIT,
      "edit-color-role": "none",
      "edit-color-hue": "none",
      ...sized("text"),
      "edit-prop-value": /^variant = "outline"/u,
    },
  });
  const outlined = await outline.run();
  expect([outlined.next, outlined.summary]).toEqual([
    { kind: "done" },
    `Changed ${SUBMIT_LABEL}: variant: "outline", ${BIGGER}`,
  ]);
  // "secondary": the colour tied, its part tied with none, its colour the theme colour that the
  // variant is named after.
  const secondary = await elementEditHarness({
    files,
    message: "make the Submit button secondary",
    changes: ["prop"],
    nouls: { "edit-cap-color": 0.5 },
    picks: {
      "edit-target": SUBMIT,
      "edit-color-role": {
        weights: [
          ["none", 0.51],
          ["background", 0.49],
        ],
      },
      "edit-color-hue": "theme-secondary",
      "edit-prop-value": /^variant = "secondary"/u,
    },
  });
  const seconded = await secondary.run();
  expect([seconded.next, seconded.summary]).toEqual([
    { kind: "done" },
    `Changed ${SUBMIT_LABEL}: variant: "secondary"`,
  ]);
  // A tied setting question is the user's first; their answer decides the colour as the
  // classifier's would.
  for (const [chose, expected] of [
    [
      'variant "outline"',
      [{ kind: "done" }, `Changed ${SUBMIT_LABEL}: variant: "outline", ${BIGGER}`],
    ],
    ["disabled true", [leaves("missing-value", ""), undefined]],
  ] as const) {
    const tied = await elementEditHarness({
      files,
      message: "make the Submit button outline and bigger",
      changes: ["color", "size", "prop"],
      picks: {
        "edit-target": SUBMIT,
        "edit-color-role": "none",
        "edit-color-hue": "none",
        ...sized("text"),
        "edit-prop-value": { tie: [/^variant = "outline"/u, /^disabled = true/u] },
      },
    });
    const asked = await tied.run();
    expect(tied.mutate, chose).not.toHaveBeenCalled();
    const option = optionsOf(asked).find((row) => row.label === chose)?.key;
    expect(option, `${chose}: ${asked.summary}`).toBeDefined();
    const answered = await tied.answer(asked, { option: option! });
    expect(answered.next, chose).toMatchObject(expected[0]);
    if (expected[1] !== undefined) expect(answered.summary, chose).toBe(expected[1]);
    else expect(tied.mutate, chose).not.toHaveBeenCalled();
  }
  // The colour reads as no only once the setting question sets the variant (the one a theme
  // colour is named after): a setting of anything else leaves the colour, and with no part it
  // names it ends the request.
  for (const [message, hue, setting] of [
    ["make the Submit button outline and disabled", "none", /^disabled = true/u],
    ["give the Submit button a gradient and disable it", "none", /^disabled = true/u],
    ["make the Submit button secondary and disabled", "theme-secondary", /^disabled = true/u],
    ["make the Submit button secondary", "theme-secondary", /^variant = "outline"/u],
  ] as const) {
    const h = await elementEditHarness({
      files,
      message,
      changes: ["color", "prop"],
      picks: {
        "edit-target": SUBMIT,
        "edit-color-role": "none",
        "edit-color-hue": hue,
        "edit-prop-value": setting,
      },
    });
    expect((await h.run()).next, message).toMatchObject(leaves("missing-value", ""));
    expect(h.mutate, message).not.toHaveBeenCalled();
  }
  // A colour the variants do not name, or no setting answered yes: the colour stands, and with no
  // part it names it ends the request as before.
  for (const [name, script] of [
    [
      "red outline",
      {
        message: "give the Submit button a red outline and disable it",
        changes: ["color", "prop"],
        picks: { "edit-color-hue": "red", "edit-prop-value": /^disabled = true/u },
      },
    ],
    ["no setting", { message: "make the Submit button outline", changes: ["color"], picks: {} }],
  ] as const) {
    const h = await elementEditHarness({
      files,
      message: script.message,
      changes: script.changes,
      picks: { "edit-target": SUBMIT, "edit-color-role": "none", ...script.picks },
    });
    expect((await h.run()).next, name).toMatchObject(leaves("missing-value", ""));
    expect(h.mutate, name).not.toHaveBeenCalled();
  }
});

test("a setting picked asks once more over the settings not picked: a request that sets two settings of one element saves both, one setting asks one question more, and a tie on it is the user's", async () => {
  const files = [
    {
      path: "src/app.tsx",
      source: `import { Button } from "karst/catalog";
export function App() {
  return <main>
    <Button>Submit</Button>
    <h1>Projects</h1>
  </main>;
}
`,
    },
  ] as unknown as ElementFiles;
  const SUBMIT = /JSX element <Button> [^\n]*\n?[^\n]*>Submit</u;
  const SUBMIT_LABEL = '"Submit" <Button> in App (src/app.tsx)';
  const RED = "text color: red, mid (class text-red-500)";
  const OUTLINE = /^variant = "outline"/u;
  const DISABLED = /^disabled = true/u;
  /** The ids of the setting questions sent, one array per request that asked one. */
  const settingRequests = (h: { sent(): string[][] }) =>
    h
      .sent()
      .map((ids) => ids.filter((id) => /edit-prop-value/u.test(id)))
      .filter((ids) => ids.length > 0);
  // "outline and disabled": the colour answered yes with no part and no colour (it names a
  // variant), and a setting yes. Either setting first: both save, and the third question, over
  // the settings left, answers nothing else.
  for (const [first, second, line] of [
    [OUTLINE, DISABLED, 'variant: "outline", disabled: true'],
    [DISABLED, OUTLINE, 'disabled: true, variant: "outline"'],
  ] as const) {
    const h = await elementEditHarness({
      files,
      message: "make the Submit button outline and disabled",
      changes: ["color", "prop"],
      picks: {
        "edit-target": SUBMIT,
        "edit-color-role": "none",
        "edit-color-hue": "none",
        "edit-prop-value": first,
        "edit-prop-value-2": second,
      },
    });
    const saved = await h.run();
    expect([saved.next, saved.summary], line).toEqual([
      { kind: "done" },
      `Changed ${SUBMIT_LABEL}: ${line}`,
    ]);
    expect(settingRequests(h), line).toEqual([
      ["edit-prop-value"],
      ["edit-prop-value-2"],
      ["edit-prop-value-3"],
    ]);
    // Each question after the first lists only the settings not picked yet, then none of these
    // and nothing else.
    const asked = h.requests.find((questions) => "edit-prop-value-2" in questions)!;
    const criteria = Object.values(asked["edit-prop-value-2"]!.criteria!);
    expect(
      criteria.some((text) => first.test(text)),
      line,
    ).toBe(false);
    expect(
      criteria.some((text) => second.test(text)),
      line,
    ).toBe(true);
    expect(criteria.slice(-2), line).toEqual([
      "None of these: the request also sets a setting or a value that is not listed",
      "Nothing else: the request sets no other setting of the element",
    ]);
    expect(asked["edit-prop-value-2"]!.instructions, line).toMatch(
      /^The latest request sets (variant = "outline"|disabled = true) on one element \(see element\)\. Does it also set another/u,
    );
  }
  // "outline" alone: one question more, answered nothing else, and the variant saves.
  const alone = await elementEditHarness({
    files,
    message: "make the Submit button outline",
    changes: ["color", "prop"],
    picks: {
      "edit-target": SUBMIT,
      "edit-color-role": "none",
      "edit-color-hue": "none",
      "edit-prop-value": OUTLINE,
    },
  });
  const outlined = await alone.run();
  expect([outlined.next, outlined.summary]).toEqual([
    { kind: "done" },
    `Changed ${SUBMIT_LABEL}: variant: "outline"`,
  ]);
  expect(settingRequests(alone)).toEqual([["edit-prop-value"], ["edit-prop-value-2"]]);
  // "red and disabled": the variant that repeats the colour is dropped whichever question picks
  // it, the questions go on past it, and the colour and disabled save.
  for (const [first, second] of [
    [DISABLED, /^variant = "destructive"/u],
    [/^variant = "destructive"/u, DISABLED],
  ] as const) {
    const h = await elementEditHarness({
      files,
      message: "make the Submit button red and disabled",
      changes: ["color", "prop"],
      picks: {
        "edit-target": SUBMIT,
        ...RECOLOR,
        "edit-prop-value": first,
        "edit-prop-value-2": second,
      },
    });
    const saved = await h.run();
    expect([saved.next, saved.summary], String(first)).toEqual([
      { kind: "done" },
      `Changed ${SUBMIT_LABEL}: disabled: true, ${RED}`,
    ]);
    expect(settingRequests(h), String(first)).toEqual([
      ["edit-prop-value"],
      ["edit-prop-value-2"],
      ["edit-prop-value-3"],
    ]);
  }
  // A dropped pick asks one question more, which neither names it as set (that would prime the
  // answer) nor offers its setting again: "red" answered the variant, then nothing else.
  const red = await elementEditHarness({
    files,
    message: "make the Submit button red",
    changes: ["color", "prop"],
    picks: { "edit-target": SUBMIT, ...RECOLOR, "edit-prop-value": /^variant = "destructive"/u },
  });
  const recoloured = await red.run();
  expect([recoloured.next, recoloured.summary]).toEqual([
    { kind: "done" },
    `Changed ${SUBMIT_LABEL}: ${RED}`,
  ]);
  expect(settingRequests(red)).toEqual([["edit-prop-value"], ["edit-prop-value-2"]]);
  const afterDropped = red.requests.find((questions) => "edit-prop-value-2" in questions)![
    "edit-prop-value-2"
  ]!;
  expect(afterDropped.instructions).toBe(
    "The latest request may set a value of one element (see element). Does it set one of these settings of the element, and to what?",
  );
  expect(Object.values(afterDropped.criteria!).some((text) => text.startsWith("variant = "))).toBe(
    false,
  );
  expect(Object.values(afterDropped.criteria!).some((text) => DISABLED.test(text))).toBe(true);
  // A tie among keys that all drop beside the colour ("none of these" and "nothing else", or
  // "none of these" and the variant that repeats the colour) drops them without asking; a tied
  // setting leads on to the next question, as a dropped pick does.
  for (const [name, picks, line, requests] of [
    [
      "after disabled",
      {
        "edit-prop-value": DISABLED,
        "edit-prop-value-2": { tie: [/^None of these/u, /^Nothing else/u] },
      },
      `disabled: true, ${RED}`,
      2,
    ],
    [
      "first",
      {
        "edit-prop-value": { tie: [/^None of these/u, /^variant = "destructive"/u] },
        "edit-prop-value-2": DISABLED,
      },
      `disabled: true, ${RED}`,
      3,
    ],
  ] as const) {
    const h = await elementEditHarness({
      files,
      message: "make the Submit button red and disabled",
      changes: ["color", "prop"],
      picks: { "edit-target": SUBMIT, ...RECOLOR, ...picks },
    });
    const saved = await h.run();
    expect([saved.next, saved.summary], name).toEqual([
      { kind: "done" },
      `Changed ${SUBMIT_LABEL}: ${line}`,
    ]);
    expect(settingRequests(h).length, name).toBe(requests);
  }
  // A setting a later question picks that no request word names, by its name or its value, is
  // the user's to confirm; a word that starts the name ("disable") names it.
  const named = await elementEditHarness({
    files,
    message: "disable the Submit button and make it outline",
    changes: ["color", "prop"],
    picks: {
      "edit-target": SUBMIT,
      "edit-color-role": "none",
      "edit-color-hue": "none",
      "edit-prop-value": OUTLINE,
      "edit-prop-value-2": DISABLED,
    },
  });
  expect((await named.run()).summary).toBe(
    `Changed ${SUBMIT_LABEL}: variant: "outline", disabled: true`,
  );
  for (const [chose, expected] of [
    ["nothing else", 'variant: "outline"'],
    ['size "lg"', 'variant: "outline", size: "lg"'],
  ] as const) {
    const unnamed = await elementEditHarness({
      files,
      message: "make the Submit button outline and disabled",
      changes: ["color", "prop"],
      picks: {
        "edit-target": SUBMIT,
        "edit-color-role": "none",
        "edit-color-hue": "none",
        "edit-prop-value": OUTLINE,
        "edit-prop-value-2": /^size = "lg"/u,
      },
    });
    const asked = await unnamed.run();
    expect(asked.pending, chose).toMatchObject({
      state: { kind: "tie", question: "edit-prop-value-2" },
    });
    expect(
      optionsOf(asked).map((row) => row.label),
      chose,
    ).toEqual(['size "lg"', "nothing else"]);
    expect(unnamed.mutate, chose).not.toHaveBeenCalled();
    const option = optionsOf(asked).find((row) => row.label === chose)!.key;
    const answered = await unnamed.answer(asked, { option });
    expect([answered.next, answered.summary], chose).toEqual([
      { kind: "done" },
      `Changed ${SUBMIT_LABEL}: ${expected}`,
    ]);
  }
  // A setting not listed, named after one that is: beside a colour it repeats the colour and is
  // dropped; beside a text change the user is asked.
  const unlisted = await elementEditHarness({
    files,
    message: "make the Submit button red, disabled and full width",
    changes: ["color", "prop"],
    picks: {
      "edit-target": SUBMIT,
      ...RECOLOR,
      "edit-prop-value": DISABLED,
      "edit-prop-value-2": "none",
    },
  });
  const dropped = await unlisted.run();
  expect([dropped.next, dropped.summary]).toEqual([
    { kind: "done" },
    `Changed ${SUBMIT_LABEL}: disabled: true, ${RED}`,
  ]);
  // On a question after the first, a "none of these" that would end the request is the user's:
  // between none of these, which ends it, and nothing else, which saves the settings read.
  for (const [chose, ends] of [
    ["none of these", true],
    ["nothing else", false],
  ] as const) {
    const renamed = await elementEditHarness({
      files,
      message: 'rename the Submit button "Send", disable it and make it full width',
      changes: ["label", "prop"],
      picks: {
        "edit-target": SUBMIT,
        "edit-label-text": /Send/u,
        "edit-prop-value": DISABLED,
        "edit-prop-value-2": "none",
      },
    });
    const asked = await renamed.run();
    expect(asked.pending, chose).toMatchObject({
      state: { kind: "tie", question: "edit-prop-value-2" },
    });
    expect(
      optionsOf(asked).map((row) => row.label),
      chose,
    ).toEqual(["none of these", "nothing else"]);
    expect(renamed.mutate, chose).not.toHaveBeenCalled();
    const option = optionsOf(asked).find((row) => row.label === chose)!.key;
    const answered = await renamed.answer(asked, { option });
    if (ends) {
      expect(answered.next, chose).toMatchObject(
        leaves("unsupported-target", `does not apply to the element ${SUBMIT_LABEL}`),
      );
      expect(renamed.mutate, chose).not.toHaveBeenCalled();
    } else expect(answered.next, chose).toEqual({ kind: "done" });
  }
  // A lone setting answered none ends the request as before, with no question more.
  const lone = await elementEditHarness({
    files,
    message: "make the Submit button disabled",
    changes: ["prop"],
    picks: { "edit-target": SUBMIT, "edit-prop-value": "none" },
  });
  expect((await lone.run()).next).toMatchObject(
    leaves("unsupported-target", `does not apply to the element ${SUBMIT_LABEL}`),
  );
  expect(settingRequests(lone)).toEqual([["edit-prop-value"]]);
  // A tie on the question after the first is the user's; the answer resumes the turn, which asks
  // the next question over the settings left.
  for (const [chose, expected, after] of [
    ["disabled true", 'variant: "outline", disabled: true', ["edit-prop-value-3"]],
    ["nothing else", 'variant: "outline"', []],
  ] as const) {
    const tied = await elementEditHarness({
      files,
      message: "make the Submit button outline and disabled",
      changes: ["color", "prop"],
      picks: {
        "edit-target": SUBMIT,
        "edit-color-role": "none",
        "edit-color-hue": "none",
        "edit-prop-value": OUTLINE,
        "edit-prop-value-2": { tie: [DISABLED, /^Nothing else/u] },
      },
    });
    const asked = await tied.run();
    expect(asked.pending, chose).toMatchObject({
      state: { kind: "tie", question: "edit-prop-value-2" },
    });
    expect(tied.mutate, chose).not.toHaveBeenCalled();
    const option = optionsOf(asked).find((row) => row.label === chose)?.key;
    expect(option, `${chose}: ${asked.summary}`).toBeDefined();
    const before = tied.sent().length;
    const answered = await tied.answer(asked, { option: option! });
    expect([answered.next, answered.summary], chose).toEqual([
      { kind: "done" },
      `Changed ${SUBMIT_LABEL}: ${expected}`,
    ]);
    expect(
      tied
        .sent()
        .slice(before)
        .flatMap((ids) => ids.filter((id) => /edit-prop-value/u.test(id))),
      chose,
    ).toEqual(after);
  }
  // On one of several targets: the Button's two settings save beside the heading's colour.
  const thing = (label: string, tag: string) =>
    new RegExp(`The thing: the element "${label}" <${tag}> `, "u");
  const several = await severalHarness(
    [
      [thing("Submit", "Button"), 1],
      [thing("Projects", "h1"), 1],
    ],
    "two",
    {
      files,
      message: "make the Submit button outline and disabled and the Projects heading red",
      changes: ["color"],
      // The element's follow-up questions name no thing: they are scripted by their ids.
      picks: { ...RECOLOR, "edit-prop-value": OUTLINE, "edit-prop-value-2": DISABLED },
      about: [
        {
          thing: thing("Submit", "Button"),
          changes: { color: 1, prop: 1 },
          picks: { "edit-color-role": "none", "edit-color-hue": "none" },
        },
      ],
    },
  );
  const both = await several.run();
  expect([both.next, both.summary]).toEqual([
    { kind: "done" },
    `Changed ${SUBMIT_LABEL}: variant: "outline", disabled: true; "Projects" <h1> in App (src/app.tsx): ${RED}`,
  ]);
});

test("two questions to the user across two targets are asked one at a time, and the second answer saves both changes", async () => {
  const site = { tie: [/^The text written inside the element/u, /^The property title/u] };
  const h = await severalHarness(BOTH, "two", {
    about: [
      { thing: H1, changes: { label: 0.5 } },
      { thing: BUTTON, changes: { label: 1 }, picks: { "edit-label-site": site } },
    ],
  });
  const first = await h.run();
  const [heading, button] = [keyOf(h, H1), keyOf(h, BUTTON)];
  expect(first.pending).toMatchObject({
    question: `Which did you mean for the text change (${H1_LABEL})?`,
    state: { kind: "tie", question: `${heading}-edit-cap-label`, editTargets: [heading, button] },
  });
  const second = await h.answer(first, { option: "yes" });
  expect(second.pending).toMatchObject({
    question: `Which did you mean for the text to change (${BUTTON_LABEL})?`,
    state: {
      kind: "tie",
      question: `${button}-edit-label-site`,
      editTargets: [heading, button],
      decisions: { [`${heading}-edit-cap-label`]: "yes" },
    },
  });
  expect(h.mutate).not.toHaveBeenCalled();
  const saved = await h.answer(second, { option: "content" });
  expect([saved.next, saved.summary]).toEqual([
    { kind: "done" },
    `Changed ${H1_LABEL}: text: "Go"; ${BUTTON_LABEL}: text: "Go"`,
  ]);
  expect(h.sets()).toEqual([[says(h.handle("<h1>"), "Go"), says(h.handle("<button"), "Go")]]);
});

test("a run nobody can answer changes several things only when nothing is the user's: a tie or a change-all question ends it", async () => {
  const generation = {
    kind: "generate",
    origin: "application",
    instructions: "run",
    runLine: "The run cannot ask.",
  } as const;
  // Everything decided: the set is saved.
  const decided = await severalHarness(BOTH, "two");
  expect((await decided.run({ mode: "generation", generation })).next).toEqual({ kind: "done" });
  expect(decided.sets()).toEqual([
    [says(decided.handle("<h1>"), "Go"), says(decided.handle("<button"), "Go")],
  ]);
  for (const route of ["classifier-only", "classifier-then-agent"] as const) {
    // A target's tie: refused as undecided, or handed to Pi with the chosen things.
    const tied = await severalHarness(BOTH, "two", {
      about: [{ thing: H1, changes: { label: 0.5 } }],
    });
    const undecided = await tied.run({ mode: "generation", route, generation });
    if (route === "classifier-only")
      expect(undecided.next).toMatchObject({
        kind: "refused",
        diagnostic: { code: "KST_CLASSIFIER_UNDECIDED" },
      });
    else
      expect(undecided.next).toMatchObject({
        kind: "handoff",
        prompt: expect.stringContaining(`change ${BUTTON_LABEL}`),
      });
    expect(undecided.pending, route).toBeUndefined();
    // An element that may render more than once needs the user's change-all answer.
    const repeated = await severalHarness(
      [
        [H1, 1],
        [LI, 1],
      ],
      "two",
    );
    const outcome = await repeated.run({ mode: "generation", route, generation });
    if (route === "classifier-only")
      expect(outcome.next).toMatchObject(
        leaves("unsupported-target", `the element ${LI_LABEL} is not proven to render once`),
      );
    else
      expect(outcome.next).toMatchObject({
        kind: "handoff",
        prompt: expect.stringContaining(`the element ${LI_LABEL} is not proven to render once`),
      });
    // The candidates' form is the user's too.
    const form = await severalHarness(
      [
        [H1, 1],
        [BUTTON, 0.5],
      ],
      "two",
    );
    const unasked = await form.run({ mode: "generation", route, generation });
    expect(unasked.next.kind, route).toBe(route === "classifier-only" ? "refused" : "handoff");
    for (const h of [tied, repeated, form]) expect(h.mutate, route).not.toHaveBeenCalled();
  }
});

test("three things chosen from the classifier's own answers are one set of three; a different change for each of two stays with its own target", async () => {
  const three = await severalHarness(
    [
      [H1, 1],
      [BUTTON, 1],
      [LI, 1],
    ],
    "three",
  );
  const asked = await three.run();
  const [heading, button, li] = [keyOf(three, H1), keyOf(three, BUTTON), keyOf(three, LI)];
  // No form: the three yes answers and the count agree. Each has its round, then the one review, then the element under <For> asks the user.
  expect(three.sent().slice(3)).toEqual([
    roundOf(heading),
    roundOf(button),
    [`${button}-edit-label-site`],
    roundOf(li),
    REVIEW_SET_IDS,
  ]);
  expect(asked.pending).toMatchObject({
    state: { kind: "element-scope", target: li, editTargets: [heading, button, li] },
  });
  const saved = await three.answer(asked, { option: "all" });
  expect([saved.next, saved.summary]).toEqual([
    { kind: "done" },
    `Changed ${H1_LABEL}: text: "Go"; ${BUTTON_LABEL}: text: "Go"; ${LI_LABEL}: text: "Go"`,
  ]);
  expect(three.sets()).toEqual([
    [
      says(three.handle("<h1>"), "Go"),
      says(three.handle("<button"), "Go"),
      says(three.handle("<li>"), "Go", "all"),
    ],
  ]);

  // "Make the title red and the button bigger": the title gets the color only, the button the size only.
  const [TITLE, SAVE_BUTTON] = [
    /The thing: the element "Recent" <h2> /u,
    /The thing: the element "Save" <Button> /u,
  ];
  const h = await severalHarness(
    [
      [TITLE, 1],
      [SAVE_BUTTON, 1],
    ],
    "two",
    {
      files: STYLED_FILES,
      message: "make the title red and the button bigger",
      changes: ["color", "size"],
      about: [
        { thing: TITLE, changes: { color: 1 } },
        { thing: SAVE_BUTTON, changes: { size: 1 } },
      ],
      picks: { ...RECOLOR, ...sized("element") },
    },
  );
  const outcome = await h.run();
  expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
  expect(traceOf(outcome).interpretations).toEqual([
    'change "Save" <Button> in App (src/app.tsx)',
    '  element size: 1 step bigger (size="lg")',
    'change "Recent" <h2> in App (src/app.tsx)',
    "  text color: red, mid (class text-red-500)",
  ]);
  const classes = (
    h.sets()[0] as unknown as readonly {
      readonly nfEdit: {
        readonly operations: readonly {
          readonly target: unknown;
          readonly name: string;
          readonly valueExpression: string;
        }[];
      };
    }[]
  ).map((entry) =>
    entry.nfEdit.operations.map((operation) => [
      operation.target,
      operation.name,
      operation.valueExpression,
    ]),
  );
  expect(classes).toEqual([
    [[h.handle("<Button>Save"), "size", '"lg"']],
    [[h.handle("<h2"), "class", '"text-xl text-red-500"']],
  ]);
  expect(h.sets()).toHaveLength(1);
});

// The review and the save of two or three chosen things.
const BOTH = [
  [H1, 1],
  [BUTTON, 1],
] as const;
const UNASKED =
  "the proposed set of changes changes something the request does not ask to change; nothing was saved";
/** A refused change set whose diagnostic names the entry at `index`. */
const refusedEntry = (code: string, index: number, params: Record<string, JsonValue> = {}) =>
  ({
    status: "refused" as const,
    savedBasis: undefined,
    diagnostics: [
      { code, fault: "user", message: `${code} refused`, repair: { id: "repair", params } },
    ],
    application: { entries: [{ index, outcome: "refused" }] },
  }) as unknown as Partial<SourceTargetResultV1>;

test("the changes of several things are reviewed once together: a part left over, or a change the request does not ask for, saves nothing", async () => {
  const left = await severalHarness(BOTH, "two", { picks: { "review1-leftover": "s0" } });
  expect((await left.run()).next).toMatchObject(
    leaves(
      "leftover",
      "the proposed set of changes does not cover the whole request; nothing was saved",
    ),
  );
  expect(left.mutate).not.toHaveBeenCalled();
  // The other direction: the leftover question cannot name a change one thing took from another's part.
  const extra = await severalHarness(BOTH, "two", {
    nouls: { "edit-several": 1, "review1-unasked": 1 },
  });
  const outcome = await extra.run();
  expect(outcome.next).toMatchObject(leaves("unasked-change", UNASKED));
  expect(extra.requests.at(-1)!["review1-unasked"]).toMatchObject({
    type: "noul",
    instructions: expect.stringContaining(
      "Does the built result (see built) change something the latest request does not ask to change",
    ),
  });
  expect(extra.mutate).not.toHaveBeenCalled();
  // On classifier-then-agent the chosen things go to Pi with the request.
  const handed = await severalHarness(BOTH, "two", {
    nouls: { "edit-several": 1, "review1-unasked": 1 },
  });
  expect((await handed.run({ route: "classifier-then-agent" })).next).toMatchObject({
    kind: "handoff",
    prompt: expect.stringContaining(`change ${BUTTON_LABEL}`),
  });
  // The review comes before a target's change-all question: the user is not asked about a change the review refuses.
  const scoped = await severalHarness(
    [
      [H1, 1],
      [LI, 1],
    ],
    "two",
    { nouls: { "edit-several": 1, "review1-unasked": 1 } },
  );
  const refused = await scoped.run();
  expect(refused.next).toMatchObject(leaves("unasked-change", UNASKED));
  expect(refused.pending).toBeUndefined();
  // The classifier cannot tell: the user's yes or no. Yes saves nothing; no saves the set, and the classifier is asked nothing again.
  const unsure = await severalHarness(BOTH, "two", {
    nouls: { "edit-several": 1, "review1-unasked": 0.5 },
  });
  const asked = await unsure.run();
  // The user is shown the changes the answer "no" saves, each as the summary says it.
  expect(asked.pending).toMatchObject({
    question: `The request would be saved as these changes: ${H1_LABEL}: text: "Go"; ${BUTTON_LABEL}: text: "Go". Does this change anything the request did not ask for?`,
    state: {
      format: 6,
      kind: "tie",
      question: "review1-unasked",
      editTargets: [keyOf(unsure, H1), keyOf(unsure, BUTTON)],
    },
  });
  expect(optionsOf(asked)).toEqual([
    { key: "yes", label: "Yes, something the request did not ask for" },
    { key: "no", label: "No, only what the request asks for" },
  ]);
  expect(asked.pending!.note).toBeUndefined();
  const before = unsure.sent().length;
  expect((await unsure.answer(asked, { option: "yes" })).next).toMatchObject(
    leaves("unasked-change", UNASKED),
  );
  expect(unsure.mutate).not.toHaveBeenCalled();
  expect((await unsure.answer(asked, { option: "no" })).next).toEqual({ kind: "done" });
  expect(unsure.mutate).toHaveBeenCalledTimes(1);
  expect(unsure.sent()).toHaveLength(before);
});

test("a change set holds the changes left to make: one left is the single edit it would be, none left ends unchanged, and only the host's saved result is a save", async () => {
  // The Publish button is green already: one entry is left, and it is submitted as that element's own edit.
  const files = [
    {
      path: "src/app.tsx",
      source: `import { Button } from "karst/catalog";
export function App() {
  return <main>
    <Button>Save</Button>
    <Button class="bg-green-500 px-8">Publish</Button>
    <Button class="bg-green-500">Send</Button>
  </main>;
}
`,
    },
  ] as unknown as ElementFiles;
  const thing = (label: string) => new RegExp(`The thing: the element "${label}" <Button> `, "u");
  const green = (shade: string) => ({
    "edit-color-role": "background",
    "edit-color-hue": "green",
    "edit-color-shade": shade,
  });
  const [PUBLISH_LABEL, SEND_LABEL, SAVE_LABEL] = ["Publish", "Send", "Save"].map(
    (label) => `"${label}" <Button> in App (src/app.tsx)`,
  );
  const already = "background color: green, as light or dark as now (it already has bg-green-500)";
  const one = await severalHarness(
    [
      [thing("Save"), 1],
      [thing("Publish"), 1],
    ],
    "two",
    {
      files,
      message: "make the Save and Publish buttons green",
      changes: ["color"],
      about: [
        { thing: thing("Save"), picks: green("mid") },
        { thing: thing("Publish"), picks: green("same") },
      ],
    },
  );
  const single = await one.run();
  expect([single.next, single.summary]).toEqual([
    { kind: "done" },
    `Changed ${SAVE_LABEL}: background color: green, mid (class bg-green-500 hover:bg-green-500/85); ${PUBLISH_LABEL}: ${already}. ${SAVE_LABEL}: ${TEXT_NOTE}`,
  ]);
  expect(one.sets()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          property(one.handle("<Button>Save"), "class", "bg-green-500 hover:bg-green-500/85"),
        ],
      },
    ],
  ]);
  // Both are green already: nothing is submitted.
  const none = await severalHarness(
    [
      [thing("Publish"), 1],
      [thing("Send"), 1],
    ],
    "two",
    {
      files,
      message: "make the Publish and Send buttons green",
      changes: ["color"],
      picks: green("same"),
    },
  );
  const idle = await none.run();
  expect([idle.next, idle.summary]).toEqual([
    { kind: "done" },
    "Every one of these already has what the request asks for; nothing was changed",
  ]);
  expect(traceOf(idle).interpretations).toEqual([
    `change ${PUBLISH_LABEL}`,
    `  ${already}`,
    `change ${SEND_LABEL}`,
    `  ${already}`,
  ]);
  expect(none.mutate).not.toHaveBeenCalled();
  // The host finds the whole set as asked: the same end.
  const same = await severalHarness(BOTH, "two", {
    result: () => ({ status: "unchanged", savedBasis: undefined }),
  });
  const unchanged = await same.run();
  expect([unchanged.next, unchanged.summary]).toEqual([
    { kind: "done" },
    "Every one of these already has what the request asks for; nothing was changed",
  ]);
  // One entry the host found as asked: the set is saved, and the summary says which.
  const partly = await severalHarness(BOTH, "two", {
    result: () => ({
      application: {
        entries: [
          { index: 0, outcome: "unchanged" },
          { index: 1, outcome: "changed" },
        ],
      },
    }),
  });
  const saved = await partly.run();
  expect([saved.next, saved.summary]).toEqual([
    { kind: "done" },
    `Changed ${H1_LABEL}: text: "Go" (already so); ${BUTTON_LABEL}: text: "Go"`,
  ]);
  // A refusal that names no entry refuses the request: the user's diagnostic as it is, anything else as KST_CLASSIFIER_CONTROLLER_FAILED.
  for (const [fault, code] of [
    ["user", "KST_DRAFT_TURN_WRITE_REFUSED"],
    ["internal", "KST_CLASSIFIER_CONTROLLER_FAILED"],
  ] as const) {
    const h = await severalHarness(BOTH, "two", {
      result: () =>
        ({
          status: "refused",
          savedBasis: undefined,
          application: { entries: [] },
          diagnostics: [
            {
              code: "KST_DRAFT_TURN_WRITE_REFUSED",
              fault,
              message: "A batch requires a saved, clean target",
              repair: { id: "edit-draft-with-source-tools", params: { tool: "application_write" } },
            },
          ],
        }) as never,
    });
    const outcome = await h.run();
    expect(outcome.next, fault).toMatchObject({ kind: "refused", diagnostic: { code } });
    expect(outcome.pending, fault).toBeUndefined();
    expect(h.mutate, fault).toHaveBeenCalledTimes(1);
  }
});

test("a refused entry keeps its meaning for its own target, by the index it was submitted at; two entries that change one object leave the classifier", async () => {
  // KST_EDIT_SCOPE_AMBIGUOUS on the second entry is the button's change-all question; its answer resubmits the same set with that entry's scope.
  const h = await severalHarness(BOTH, "two", {
    result: (request) =>
      (request.applicationWrite?.operations[1] as { nfEdit?: { scope?: string } } | undefined)
        ?.nfEdit?.scope === undefined
        ? refusedEntry("KST_EDIT_SCOPE_AMBIGUOUS", 1)
        : undefined,
  });
  const asked = await h.run();
  const [heading, button] = [keyOf(h, H1), keyOf(h, BUTTON)];
  expect(asked.pending).toMatchObject({
    question:
      `The element ${BUTTON_LABEL} may appear in more than one place. This change (text: "Go") applies to every place it appears. Change all, or leave it? ` +
      "Leaving it makes none of the request's other changes either.",
    state: {
      format: 6,
      kind: "element-scope",
      request: GO,
      target: button,
      editTargets: [heading, button],
    },
  });
  const sent = h.sent().length;
  const all = await h.answer(asked, { option: "all" });
  expect([all.next, all.summary]).toEqual([
    { kind: "done" },
    `Changed ${H1_LABEL}: text: "Go"; ${BUTTON_LABEL}: text: "Go"`,
  ]);
  expect(h.sets()).toEqual([
    [says(h.handle("<h1>"), "Go"), says(h.handle("<button"), "Go")],
    [says(h.handle("<h1>"), "Go"), says(h.handle("<button"), "Go", "all")],
  ]);
  expect(h.sent()).toHaveLength(sent);
  // Leaving it drops the whole request, with no handoff on either route.
  for (const route of ["classifier-only", "classifier-then-agent"] as const) {
    const left = await h.answer(asked, { option: "leave" }, { route });
    expect([left.next, left.summary], route).toEqual([
      { kind: "done" },
      "Left the element as it is; none of the request's changes was made",
    ]);
  }
  expect(h.mutate).toHaveBeenCalledTimes(2);
  // A change that is not the classifier's leaves, naming the entry's own element.
  for (const [code, index, params, detail] of [
    [
      "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
      0,
      { instance: "i:owner" },
      `the element ${H1_LABEL} is inside template instance i:owner, which the classifier changes only through its slots`,
    ],
    [
      "KST_EDIT_OPERATION_REFUSED",
      1,
      {},
      `the host cannot make this change to the element ${BUTTON_LABEL}: KST_EDIT_OPERATION_REFUSED refused`,
    ],
    [
      "KST_SOURCE_OPERATION_INAPPLICABLE",
      0,
      {},
      `the host cannot make this change to the element ${H1_LABEL}: KST_SOURCE_OPERATION_INAPPLICABLE refused`,
    ],
  ] as const) {
    const other = await severalHarness(BOTH, "two", {
      result: () => refusedEntry(code, index, params),
    });
    const outcome = await other.run();
    expect(outcome.next, code).toMatchObject(leaves("unsupported-target", detail));
    expect(outcome.pending, code).toBeUndefined();
  }
  // KST_BATCH_CONFLICT is never the user's: the request leaves the classifier, on classifier-then-agent to Pi.
  const collision = (entries: readonly number[], reason: string) => () =>
    ({
      status: "refused",
      savedBasis: undefined,
      application: { entries: entries.map((index) => ({ index, outcome: "refused" })) },
      diagnostics: [
        {
          code: "KST_BATCH_CONFLICT",
          fault: "user",
          message: "Entries 0 and 1 place a part in one module",
          repair: { id: "fix-batch-conflict", params: { reason, entries: [...entries] } },
        },
      ],
    }) as never;
  const placed = await severalHarness(BOTH, "two", { result: collision([0, 1], "part-placement") });
  const outcome = await placed.run();
  expect(outcome.next).toMatchObject(
    leaves(
      "several-targets",
      `the changes of ${H1_LABEL} and ${BUTTON_LABEL} cannot be saved as one change (part-placement); nothing was saved`,
    ),
  );
  expect(outcome.pending).toBeUndefined();
  expect(placed.mutate).toHaveBeenCalledTimes(1);
  const handed = await severalHarness(BOTH, "two", { result: collision([0, 1], "part-placement") });
  expect((await handed.run({ route: "classifier-then-agent" })).next).toMatchObject({
    kind: "handoff",
    prompt: expect.stringContaining("(part-placement); nothing was saved"),
  });
  const replaced = await severalHarness(BOTH, "two", {
    result: collision([1], "element-replaced"),
  });
  expect((await replaced.run()).next).toMatchObject(
    leaves(
      "several-targets",
      `the change of ${BUTTON_LABEL} cannot be saved with the request's other changes (element-replaced); nothing was saved`,
    ),
  );
});

test("one approval covers a change set: the pending record holds the set, approve submits it once with the confirmation, and reject saves nothing", async () => {
  const confirmation = { assessmentId: "assessment-1", reasons: ["changes two modules"] };
  const h = await severalHarness(BOTH, "two", {
    result: (request) =>
      request.confirmation === undefined
        ? ({ status: "confirmation-required", savedBasis: undefined, confirmation } as never)
        : undefined,
  });
  const asked = await h.run();
  const entries = [says(h.handle("<h1>"), "Go"), says(h.handle("<button"), "Go")];
  expect(asked.pending).toMatchObject({
    question: "Approve these changes?",
    form: { kind: "confirm", summary: "changes two modules" },
    state: { format: 6, kind: "set-approval", entries, confirmation },
  });
  expect(ownHelmClassifierPendingV2(JSON.parse(JSON.stringify(asked.pending)))).toEqual(
    JSON.parse(JSON.stringify(asked.pending)),
  );
  expect((await h.answer(asked, { confirm: false })).summary).toBe("Rejected; nothing was saved");
  expect(h.mutate).toHaveBeenCalledTimes(1);
  const sent = h.sent().length;
  const approved = await h.answer(asked, { confirm: true });
  expect([approved.next, approved.summary]).toEqual([{ kind: "done" }, "Saved after approval"]);
  expect(
    h.mutate.mock.calls.map(([, request]) => [
      request.operation,
      request.applicationWrite?.operations,
      request.confirmation,
    ]),
  ).toEqual([
    ["application-write", entries, undefined],
    ["application-write", entries, confirmation],
  ]);
  expect(h.sent()).toHaveLength(sent);
  // A stored set that is not a change set does not resume.
  const broken = {
    ...asked,
    pending: {
      ...asked.pending!,
      state: {
        ...(asked.pending!.state as Record<string, JsonValue>),
        entries: [entries[0]] as unknown as JsonValue,
      },
    },
  };
  expect((await h.answer(broken, { confirm: true })).next).toMatchObject({
    kind: "refused",
    diagnostic: { code: "KST_CLASSIFIER_QUESTION_STALE" },
  });
});

test("one thing picked among several named gets only its own change, and a tie about it keeps the pick", async () => {
  // The request names two things with a change each; the user switches the button off.
  const h = await severalHarness(
    [
      [H1, 0.5],
      [BUTTON, 0.5],
    ],
    "two",
    {
      message: "make the title red and the button bigger",
      changes: ["color", "size"],
      about: [
        { thing: H1, changes: { color: 1 } },
        { thing: BUTTON, changes: { size: 1 } },
      ],
      picks: { ...RECOLOR, ...sized("text") },
    },
  );
  const asked = await h.run();
  const heading = switchesOf(asked).key(H1_LABEL);
  const outcome = await h.answer(asked, { value: { targets: [heading] } });
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    `Changed ${H1_LABEL}: text color: red, mid (class text-red-500)`,
  ]);
  expect(h.edits()).toEqual([
    ["nf-edit", { operations: [property(h.handle("<h1>"), "class", "text-red-500")] }, undefined],
  ]);
  expect(
    h.requests
      .at(-2)!
      [`${heading}-edit-cap-size`]!.instructions.endsWith(
        `${ABOUT_ONE}the element ${H1_LABEL}, written as:\n<h1>Projects</h1>`,
      ),
  ).toBe(true);

  // A tie about the one chosen thing keeps it: the answer resumes on that target without the trigger or the candidates.
  const tied = await severalHarness([[BUTTON, 1]], "one", {
    picks: {
      "edit-label-site": { tie: [/^The text written inside the element/u, /^The property title/u] },
    },
  });
  const which = await tied.run();
  const button = keyOf(tied, BUTTON);
  expect(which.pending).toMatchObject({
    state: { kind: "tie", question: `${button}-edit-label-site`, editTargets: [button] },
  });
  const before = tied.sent().length;
  const picked = await tied.answer(which, { option: "p0" });
  expect(picked.next, picked.summary).toEqual({ kind: "done" });
  expect(tied.sent().slice(before)).toEqual([["review1-leftover", "review1-next"]]);
  expect(tied.edits()).toEqual([
    ["nf-edit", { operations: [property(tied.handle("<button"), "title", "Go")] }, undefined],
  ]);
  // A chosen thing the element read says the classifier cannot write is refused like any target.
  const locked = await severalHarness([[H1, 1]], "one", { writable: () => false });
  expect((await locked.run()).next).toMatchObject(
    leaves(
      "unsupported-target",
      `this target cannot write src/app.tsx, which holds the element ${H1_LABEL}; nothing was saved`,
    ),
  );
  expect(locked.mutate).not.toHaveBeenCalled();
});

test("a template instance is inside the elements that hold its mount, and candidates that read the same are not asked", async () => {
  // <main> holds the mounts of the instance that owns Twice: both answered yes is one inside the
  // other, the user's to settle, and the form starts with the instance alone.
  const nested = await severalHarness(
    [
      [/The thing: the template instance Owned /u, 1],
      [MAIN, 1],
    ],
    "two",
    { owned: ["<em>"], ownedName: "Twice" },
  );
  const asked = await nested.run();
  expect(asked.next, asked.summary).toEqual({ kind: "pending" });
  expect(switchesOf(asked)).toMatchObject({
    keys: ["i:owned", expect.stringMatching(/^e\d+$/u), "not-listed"],
    on: ["Owned (library:Banner) in src/parts.tsx"],
  });
  // Two template instances that read the same would share one answer: neither is asked.
  const alike = await severalHarness([], "two", { instances: 2, alike: true });
  expect((await alike.run()).next).toMatchObject(
    leaves(
      "unaskable",
      "two of the possible targets read the same and cannot be told apart; nothing was saved",
    ),
  );
  expect(
    alike
      .sent()
      .flat()
      .some((id) => id.startsWith("edit-candidate-")),
  ).toBe(false);
});

test("a handoff of a resumed turn gives Pi the request the question was asked for, and a typed reply beside it", async () => {
  const picks: Record<string, ScriptedPick> = {
    q1: { tie: [/^A new request to build/u, /^Changes something that already exists/u] },
  };
  const h = await elementEditHarness({ picks, message: "a burndown chart on the dashboard" });
  const asked = await h.run({ route: "classifier-then-agent" });
  expect(asked.pending).toMatchObject({ question: "Which did you mean for request kind?" });
  const request = `Original request (verbatim):\n\`\`\`\n${h.message}\n\`\`\`\n`;
  const picked = await h.answer(asked, { option: "new" }, { route: "classifier-then-agent" });
  expect(picked.next).toMatchObject({
    kind: "handoff",
    prompt: expect.stringContaining(`${request}\nThe classifier's interpretations`),
  });
  // A typed reply's words are the user's too.
  picks.q1 = "answer";
  picks.answer = "new";
  const typed = await h.run({
    route: "classifier-then-agent",
    message: "a new one, with a legend",
    pending: { turnId: "classifier_element", request: h.message, pending: asked.pending! },
  });
  expect(typed.next).toMatchObject({
    kind: "handoff",
    prompt: expect.stringContaining(
      `${request}\nThe classifier asked the user about this request:\n\`\`\`\nWhich did you mean for request kind?\n${optionsOf(
        asked,
      )
        .map((option, index) => `${index + 1}. ${option.label}`)
        .join("\n")}\n\`\`\`\n` +
        "The user's reply to that question (verbatim):\n```\na new one, with a legend\n```\n\nThe classifier's interpretations",
    ),
  });
  expect(optionsOf(asked).length).toBeGreaterThan(1);
});

test("more template instances than one target question holds end the turn when the request changes one thing", async () => {
  // The trigger still fits; the target question lists every template instance and does not.
  const h = await elementEditHarness({ instances: 256 });
  const outcome = await h.run();
  expect(h.sent().slice(1)).toEqual([["edit-several"]]);
  expect(outcome.next).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_CONTROLLER_FAILED",
      message: expect.stringContaining(
        "the question what to change does not fit a classifier request alone",
      ),
      repair: { params: { reason: "over-budget" } },
    },
  });
  expect(h.mutate).not.toHaveBeenCalled();
});

/** A save button and a hundred paragraphs, each paragraph's excerpt cut at 240 characters. */
const LONG_FILES = [
  {
    path: "src/app.tsx",
    source: `export function App() {
  return <main>
    <button>Save</button>
${Array.from({ length: 100 }, (_, index) => `    <p id="item-${index}" title="${"a long paragraph of words ".repeat(16)}">Item ${index}</p>`).join("\n")}
  </main>;
}
`,
  },
];
/** The estimated tokens of a request body as the client bounds it: the state, the longest model's name, the questions. */
const requestTokens = (state: unknown, questions: unknown) =>
  estimateClassifierTokens(
    JSON.stringify({
      state,
      model: CLASSIFIER_MODELS.map((entry) => entry.model).reduce((longest, model) =>
        model.length > longest.length ? model : longest,
      ),
      questions,
    }),
  );
/** Question `id`'s element options' criteria by key, and the estimated tokens of the request that sent it. */
const elementOptionsOf = (
  h: {
    readonly requests: readonly Record<string, { readonly criteria?: Record<string, string> }>[];
    readonly states: readonly unknown[];
  },
  id: string,
) => {
  const at = h.requests.findIndex((request) => id in request);
  return {
    criteria: Object.fromEntries(
      Object.entries(h.requests[at]![id]!.criteria ?? {}).filter(([key]) => /^e\d+$/u.test(key)),
    ),
    tokens: requestTokens(h.states[at], h.requests[at]),
  };
};
test("a target question packed to the classifier's limits fits a whole request: excerpts shrink for the request's own bound too", async () => {
  // The action-slots A/B's c-4 refused KST_CLASSIFIER_CONTROLLER_FAILED here: its 255 options were cut to 30,441 tokens
  // beside a 1,500-token state, within the state-plus-question bound but past the whole request's,
  // which also counts the model and the question's id. A lower request bound shows it at any size.
  const LIMIT = 16_000;
  const hide = (limits: Partial<ClassifierConfiguration> = {}) =>
    elementEditHarness({
      files: LONG_FILES,
      limits,
      message: "hide Item 7",
      changes: ["visibility"],
      picks: { "edit-target": /<p id="item-7" /u, "edit-visibility-way": "hide" },
    });
  // Under the default limits the whole excerpts go, past the lower bound.
  const roomy = await hide();
  expect((await roomy.run()).next).toEqual({ kind: "done" });
  const whole = elementOptionsOf(roomy, "edit-target");
  expect(whole.tokens).toBeGreaterThan(LIMIT);
  const h = await hide({ maxRequestTokens: LIMIT });
  const outcome = await h.run();
  expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
  const tight = elementOptionsOf(h, "edit-target");
  // Every element is still listed (the main, the button, the hundred paragraphs), each paragraph
  // shorter than with its whole excerpt, and the request fits the bound.
  expect(Object.keys(tight.criteria)).toEqual(Object.keys(whole.criteria));
  expect(Object.keys(tight.criteria)).toHaveLength(102);
  const paragraphs = Object.keys(tight.criteria).filter((key) =>
    whole.criteria[key]!.startsWith("JSX element <p> "),
  );
  expect(paragraphs).toHaveLength(100);
  for (const key of paragraphs)
    expect(tight.criteria[key]!.length, key).toBeLessThan(whole.criteria[key]!.length);
  expect(tight.tokens).toBeLessThanOrEqual(LIMIT);
});
test("a move-into question under a chosen target is packed with the instructions that name the target", async () => {
  // A target chosen among the candidates has each later question's instructions end by naming
  // it (`editQuestionTarget`): room the packed destinations have to leave.
  const LIMIT = 16_000;
  const h = await severalHarness([[BUTTON, 1]], "one", {
    files: LONG_FILES,
    limits: { maxRequestTokens: LIMIT },
    message: "move the save button into Item 7",
    changes: ["move"],
    picks: {
      "edit-move-position": "elsewhere",
      "edit-move-into": /<p id="item-7" /u,
      "edit-move-at": "last",
    },
  });
  const outcome = await h.run();
  expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
  const id = h.requests
    .flatMap((request) => Object.keys(request))
    .find((key) => key.endsWith("-edit-move-into"))!;
  expect(h.requests.flatMap((request) => Object.keys(request))).not.toContain("edit-move-into");
  const into = elementOptionsOf(h, id);
  // The hundred paragraphs, each excerpt cut further to leave the target's naming room.
  expect(Object.keys(into.criteria)).toHaveLength(100);
  expect(Object.values(into.criteria).every((criterion) => criterion!.length < 300)).toBe(true);
  expect(into.tokens).toBeLessThanOrEqual(LIMIT);
});

const MANY_FILES = [
  {
    path: "src/app.tsx",
    source: `export function App() {
  return <main>
${Array.from({ length: 65 }, (_, index) => `    <p>Item ${index}</p>`).join("\n")}
  </main>;
}
`,
  },
];
test("on a count of one a look-alike form at the 64-option limit makes room for a second yes answer", async () => {
  const files = [
    {
      path: "src/app.tsx",
      source: `export function App() {
  return <main>
    <h1>Title</h1>
${Array.from({ length: 64 }, (_, index) => `    <p>Item ${index}</p>`).join("\n")}
  </main>;
}
`,
    },
  ];
  const h = await severalHarness(
    [
      [/The thing: the element "Item 3" <p> /u, 1],
      [/The thing: the element "Title" <h1> /u, 1],
    ],
    "one",
    {
      files,
      message: 'make the item and the heading say "Go"',
      picks: { "edit-target": /^JSX element <p> [^\n]*\n<p>Item 3<\/p>/u },
    },
  );
  const asked = await h.run();
  const { labels, on } = switchesOf(asked);
  expect(labels).toHaveLength(65);
  expect(labels).toContain('"Item 3" <p> in App (src/app.tsx)');
  expect(labels.at(-2)).toBe('"Title" <h1> in App (src/app.tsx)');
  expect(on).toEqual(['"Title" <h1> in App (src/app.tsx)']);
  expect(h.mutate).not.toHaveBeenCalled();
});

test("the form lists at most 64 things: 65 to list leave the classifier, and candidates past one request are still each asked", async () => {
  const many = await severalHarness([[/The thing: the element "Item \d+" <p> /u, 0.5]], "two", {
    files: MANY_FILES,
  });
  const outcome = await many.run();
  expect(outcome.next).toMatchObject(
    leaves(
      "unaskable",
      "65 things the request may change are too many to list in one question; nothing was saved",
    ),
  );
  expect(outcome.pending).toBeUndefined();
  // A form that cannot be asked asks no focused round either.
  expect(focusRequests(many)).toEqual([]);
  // 66 candidates and the count: more than one request holds.
  const ids = many.sent().slice(2).flat();
  expect(many.sent().slice(2).length).toBeGreaterThan(1);
  expect(ids).toEqual([
    ...Array.from({ length: 66 }, (_, index) => `edit-candidate-e${index}`),
    "edit-count",
  ]);
  // 64 are listed, with "something not listed" as the 65th switch, and the protocol takes the form.
  const fits = await severalHarness(
    [[/The thing: the element "Item (?:[0-5]?\d|6[0-3])" <p> /u, 0.5]],
    "two",
    { files: MANY_FILES },
  );
  const asked = await fits.run();
  expect(switchesOf(asked).keys).toHaveLength(65);
  expect(ownHelmClassifierPendingV2(JSON.parse(JSON.stringify(asked.pending))).form).toEqual(
    asked.pending!.form,
  );
});

test("more template instances than one target question holds still reach the trigger and the candidates", async () => {
  const h = await severalHarness(
    [
      [/the template instance Banner3 \(/u, 1],
      [/the template instance Banner200 \(/u, 1],
    ],
    "three",
    { instances: 256 },
  );
  const outcome = await h.run();
  expect(h.sent()[1]).toEqual(["edit-several"]);
  expect(h.sent().flat()).not.toContain("edit-target");
  // Template instances come first, then elements, each with its own question.
  const ids = h.sent().slice(2).flat();
  expect(ids.slice(0, 256)).toEqual(
    Array.from({ length: 256 }, (_, index) => `edit-candidate-i:n${index}`),
  );
  expect(h.requests[2]!["edit-candidate-i:n3"]!.instructions).toContain(
    "The thing: the template instance Banner3 (library:Banner) in src/banner3.tsx",
  );
  // Two yes answers beside a count of three are the user's to settle: both are listed, switched on.
  expect(switchesOf(outcome)).toMatchObject({
    keys: ["i:n3", "i:n200", "not-listed"],
    on: [
      "Banner3 (library:Banner) in src/banner3.tsx",
      "Banner200 (library:Banner) in src/banner200.tsx",
    ],
  });
});

test("a run nobody can answer ends where the form would be asked", async () => {
  const generation = {
    kind: "generate",
    origin: "application",
    instructions: "run",
    runLine: "The run cannot ask.",
  } as const;
  for (const route of ["classifier-only", "classifier-then-agent"] as const) {
    const h = await severalHarness([[H1, 1]], "two");
    const outcome = await h.run({ mode: "generation", route, generation });
    const undecided =
      "The classifier could not decide what to change (tie) and a generation run has no user to ask; nothing was kept";
    if (route === "classifier-only")
      expect(outcome.next).toMatchObject({
        kind: "refused",
        diagnostic: {
          code: "KST_CLASSIFIER_UNDECIDED",
          message: expect.stringContaining(undecided),
          repair: { params: { reason: "tie", question: "what to change" } },
        },
      });
    else
      expect(outcome.next).toMatchObject({
        kind: "handoff",
        prompt: expect.stringContaining(undecided),
      });
    expect(outcome.pending).toBeUndefined();
    expect(h.mutate).not.toHaveBeenCalled();
  }
  // A run that may ask gets the form.
  const interactive = await severalHarness([[H1, 1]], "two");
  expect(
    switchesOf(
      await interactive.run({
        mode: "generation",
        generation: { ...generation, interactive: true },
      }),
    ).on,
  ).toEqual([H1_LABEL]);
});

// A tied target of a request that changes one thing: the same form of
// switches, none switched on, with nothing checked before it. Its picks are chosen targets: one is
// asked its own questions and saved alone, two or three are the chosen set.
const TIED = { tie: [/JSX element <h1> /u, /JSX element <button> /u] };
const H2_LABEL = "<h2> in App (src/app.tsx)";
const HEADING_EDIT = (h: { handle(opening: string): unknown }) => [
  "nf-edit",
  {
    operations: [
      { kind: "jsx.content.set", target: h.handle("<h1>"), content: text("Welcome home!") },
    ],
  },
  undefined,
];

test("a tied target is the user's form with no switch on: one pick is a chosen target asked its own questions, and something not listed leaves the classifier", async () => {
  const h = await elementEditHarness({ picks: { "edit-target": TIED } });
  const asked = await h.run();
  expect([asked.next, asked.summary]).toEqual([{ kind: "pending" }, "Asked: what to change"]);
  const { keys, key } = switchesOf(asked);
  expect(switchesOf(asked)).toMatchObject({
    labels: [H1_LABEL, BUTTON_LABEL, "Something not listed"],
    on: [],
  });
  // The state keeps the tied keys as the target question's decision.
  expect(asked.pending).toMatchObject({
    question: "Which of these does the request change? Switch on one to 3.",
    form: { kind: "input", step: "targets" },
    state: {
      format: 6,
      kind: "edit-targets",
      request: h.message,
      offered: keys.slice(0, 2),
      decisions: { "edit-several": "no", "edit-target": expect.arrayContaining(keys.slice(0, 2)) },
    },
  });
  expect(ownHelmClassifierPendingV2(JSON.parse(JSON.stringify(asked.pending)))).toEqual(
    JSON.parse(JSON.stringify(asked.pending)),
  );
  expect(h.mutate).not.toHaveBeenCalled();
  const before = h.sent().length;
  const picked = await h.answer(asked, { value: { targets: [key(H1_LABEL)] } });
  expect([picked.next, picked.summary]).toEqual([
    { kind: "done" },
    `Changed ${H1_LABEL}: text: "Welcome home!"`,
  ]);
  // The pick has its own round under its key, whose questions name it; the round's own leftover check is not asked again.
  expect(h.sent().slice(before)).toEqual([
    roundOf(key(H1_LABEL)),
    ["review1-leftover", "review1-next"],
  ]);
  expect(h.requests[before]![`${key(H1_LABEL)}-edit-cap-label`]!.instructions).toContain(
    `${ABOUT_ONE}the element ${H1_LABEL}, written as:\n<h1>Projects</h1>`,
  );
  expect(h.edits()).toEqual([HEADING_EDIT(h)]);
  // Something not listed alone reads as "none of these": every element was on the shortlist, so nothing is left to ask about.
  // Beside a pick it leaves the classifier as the form's own answer.
  const sent = h.sent().length;
  for (const [targets, detail] of [
    [
      ["not-listed"],
      "the request names no collection, no template instance and no element of this program that the classifier can change; nothing was saved",
    ],
    [
      [key(H1_LABEL), "not-listed"],
      "the request changes something that is not among the collections, template instances and elements the classifier can change; nothing was saved",
    ],
  ] as const) {
    const outcome = await h.answer(asked, { value: { targets: [...targets] } });
    expect(outcome.next, targets.join()).toMatchObject(leaves("no-target", detail));
    expect(outcome.pending, targets.join()).toBeUndefined();
  }
  expect(h.sent()).toHaveLength(sent);
  expect(h.mutate).toHaveBeenCalledTimes(1);

  // A later question of the picked target's turn is that target's own and keeps the pick, so its answer resumes on it.
  const follow = await elementEditHarness({
    picks: {
      "edit-target": TIED,
      "edit-label-site": { tie: [/^The text written inside the element/u, /^The property title/u] },
    },
  });
  const form = await follow.run();
  const button = switchesOf(form).key(BUTTON_LABEL);
  const which = await follow.answer(form, { value: { targets: [button] } });
  expect(which.pending).toMatchObject({
    state: { kind: "tie", question: `${button}-edit-label-site`, editTargets: [button] },
  });
  const asking = follow.sent().length;
  expect((await follow.answer(which, { option: "p0" })).next).toEqual({ kind: "done" });
  expect(follow.sent().slice(asking)).toEqual([["review1-leftover", "review1-next"]]);
  expect(follow.edits()).toEqual([
    [
      "nf-edit",
      { operations: [property(follow.handle("<button"), "title", "Welcome home!")] },
      undefined,
    ],
  ]);
});

const APPROVE_TEXT = (named: string) =>
  `The classifier read the text change in the request, but not as a change of ${named}, which you picked. Change ${named} this way?`;

test("one pick of a tied target never takes the other tied thing's change unapproved: the request's change it does not claim is the user's to approve", async () => {
  // The request names two things, the classifier said one, and its own answers hold both changes. The user switches on the heading alone.
  const crossed = {
    message: 'make the title red and the button say "Go"',
    changes: ["color", "label"],
    about: [
      { thing: H1, changes: { color: 1 } },
      { thing: BUTTON, changes: { label: 1 } },
    ],
  } as const;
  const h = await elementEditHarness({ ...crossed, picks: { "edit-target": TIED, ...RECOLOR } });
  const asked = await h.run();
  const heading = switchesOf(asked).key(H1_LABEL);
  const before = h.sent().length;
  const outcome = await h.answer(asked, { value: { targets: [heading] } });
  // The heading's own round claims the color; the request's round also holds "Go", which the heading's does not claim.
  expect(outcome.pending).toMatchObject({
    question: APPROVE_TEXT(H1_LABEL),
    form: { kind: "confirm", summary: 'text: "Go"; text color: red, mid (class text-red-500)' },
    state: { kind: "element-approval" },
  });
  expect(outcome.pending!.state).not.toHaveProperty("confirmation");
  expect(h.sent().slice(before)).toEqual([roundOf(heading), ["review1-leftover", "review1-next"]]);
  expect(h.mutate).not.toHaveBeenCalled();
  expect((await h.answer(outcome, { confirm: false })).summary).toBe("Rejected; nothing was saved");
  expect(h.mutate).not.toHaveBeenCalled();
  // The heading's own text answer unsure: the change is the approval's, and no question asks the user about it first, whose "no" the approval would override.
  const unsure = await elementEditHarness({
    ...crossed,
    about: [{ thing: H1, changes: { color: 1, label: 0.5 } }, crossed.about[1]],
    picks: { "edit-target": TIED, ...RECOLOR },
  });
  const form = await unsure.run();
  expect(
    (await unsure.answer(form, { value: { targets: [switchesOf(form).key(H1_LABEL)] } })).pending,
  ).toMatchObject({
    question: APPROVE_TEXT(H1_LABEL),
    form: { kind: "confirm", summary: 'text: "Go"; text color: red, mid (class text-red-500)' },
  });
  // The review may still send the whole request away for the part the pick leaves undone.
  const reviewed = await elementEditHarness({
    ...crossed,
    picks: { "edit-target": TIED, ...RECOLOR, "review1-leftover": "unlisted" },
  });
  const open = await reviewed.run();
  expect(
    (await reviewed.answer(open, { value: { targets: [switchesOf(open).key(H1_LABEL)] } })).next,
  ).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
      repair: { params: { reason: "leftover" } },
    },
  });
  expect(reviewed.mutate).not.toHaveBeenCalled();
});

test("one pick of a request that names no listed thing takes the request's changes on the user's approval", async () => {
  // "the card title" names none of the listed titles to the classifier: the heading's own round claims nothing, the request's round holds the text.
  const h = await elementEditHarness({
    picks: { "edit-target": TIED },
    about: [{ thing: H1, changes: {} }],
  });
  const asked = await h.run();
  const heading = switchesOf(asked).key(H1_LABEL);
  const approval = await h.answer(asked, { value: { targets: [heading] } });
  expect(approval.pending).toMatchObject({
    question: APPROVE_TEXT(H1_LABEL),
    form: { kind: "confirm", summary: 'text: "Welcome home!"' },
  });
  expect(h.mutate).not.toHaveBeenCalled();
  // The stored edit survives the record's round trip, and Approve saves it with nothing more asked.
  const kept = {
    ...approval,
    pending: JSON.parse(JSON.stringify(approval.pending)) as NonNullable<
      ClassifierTurnOutcome["pending"]
    >,
  };
  const sent = h.sent().length;
  const saved = await h.answer(kept, { confirm: true });
  expect([saved.next, saved.summary]).toEqual([{ kind: "done" }, "Saved after approval"]);
  expect(h.sent()).toHaveLength(sent);
  expect(h.edits()).toEqual([HEADING_EDIT(h)]);
  // With no user to approve, the pick's own round decides, as before.
  const generation = {
    kind: "generate",
    origin: "application",
    instructions: "run",
    runLine: "The run cannot ask.",
  } as const;
  const unasked = await elementEditHarness({
    picks: { "edit-target": TIED },
    about: [{ thing: H1, changes: {} }],
  });
  const form = await unasked.run({
    mode: "generation",
    generation: { ...generation, interactive: true },
  });
  expect(
    (
      await unasked.answer(
        form,
        { value: { targets: [switchesOf(form).key(H1_LABEL)] } },
        { mode: "generation", generation },
      )
    ).next,
  ).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
      repair: { params: { reason: "no-construction" } },
    },
  });
});

test("two picks of a tied target are each asked their own change under their own key and saved as one change set", async () => {
  const h = await elementEditHarness({
    message: 'make the title red and the button say "Go"',
    changes: ["color", "label"],
    picks: { "edit-target": TIED, ...RECOLOR, "edit-label-site": "content" },
    about: [
      { thing: H1, changes: { color: 1 } },
      { thing: BUTTON, changes: { label: 1 } },
    ],
  });
  const asked = await h.run();
  // The classifier said one thing changes, so the round asked the request's own capabilities beside the target.
  expect(h.sent().slice(1)).toEqual([["edit-several"], EDIT_ROUND_IDS]);
  const { key } = switchesOf(asked);
  const [heading, button] = [key(H1_LABEL), key(BUTTON_LABEL)];
  const before = h.sent().length;
  // In the form's order, whatever order the answer gives them.
  const outcome = await h.answer(asked, { value: { targets: [button, heading] } });
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    `Changed ${H1_LABEL}: text color: red, mid (class text-red-500); ${BUTTON_LABEL}: text: "Go"`,
  ]);
  // Neither takes the request's own answers: each has its round, whose questions name it, then one review of both.
  expect(h.sent().slice(before)).toEqual([
    roundOf(heading),
    roundOf(button),
    [`${button}-edit-label-site`],
    REVIEW_PICKED_IDS,
  ]);
  expect(h.requests[before]![`${heading}-edit-cap-color`]!.instructions).toContain(
    `${ABOUT_ONE}the element ${H1_LABEL}, written as:\n<h1>Projects</h1>`,
  );
  expect(h.sets()).toEqual([
    [
      {
        kind: "nf-edit",
        nfEdit: { operations: [property(h.handle("<h1>"), "class", "text-red-500")] },
      },
      says(h.handle("<button"), "Go"),
    ],
  ]);
  expect(traceOf(outcome).selected).toEqual([H1_LABEL, BUTTON_LABEL]);
});

test("nothing is checked before a tied target is asked: a tie one element would have settled still asks, and a pick that cannot take its change leaves the classifier", async () => {
  // <h2> holds an expression, so only <h1> can take the text. The user is asked all the same, and "none of these" is no switch.
  const h = await elementEditHarness({
    picks: {
      "edit-target": { tie: [/JSX element <h2> /u, /JSX element <h1> /u, /^None of these/u] },
    },
  });
  const asked = await h.run();
  // In the candidates' order, whatever order the classifier's answer ranks them in.
  expect(switchesOf(asked)).toMatchObject({
    labels: [H1_LABEL, H2_LABEL, "Something not listed"],
    on: [],
  });
  const { key } = switchesOf(asked);
  // The pick that cannot take the change leaves the classifier, alone or beside one that can.
  for (const targets of [[key(H2_LABEL)], [key(H1_LABEL), key(H2_LABEL)]]) {
    const outcome = await h.answer(asked, { value: { targets } });
    expect(outcome.next, String(targets.length)).toMatchObject(
      leaves(
        "unsupported-target",
        `the text change does not apply to the element ${H2_LABEL}: its content is not one literal text; nothing was saved`,
      ),
    );
    expect(outcome.pending, String(targets.length)).toBeUndefined();
  }
  expect(h.mutate).not.toHaveBeenCalled();
  expect((await h.answer(asked, { value: { targets: [key(H1_LABEL)] } })).next).toEqual({
    kind: "done",
  });
  expect(h.edits()).toEqual([HEADING_EDIT(h)]);

  // A part of the request no listed change does ends the picked target's turn, not the question before it.
  const leftover = await elementEditHarness({
    picks: { "edit-target": TIED, "edit-leftover": "s0" },
  });
  const open = await leftover.run();
  expect(open.next, open.summary).toEqual({ kind: "pending" });
  expect(
    (await leftover.answer(open, { value: { targets: [switchesOf(open).key(H1_LABEL)] } })).next,
  ).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
      repair: { params: { reason: "leftover" } },
    },
  });
  expect(leftover.sent().flat()).not.toContain("review1-leftover");
  expect(leftover.mutate).not.toHaveBeenCalled();

  // One candidate tied with "none of these" is a form of one switch.
  const single = await elementEditHarness({
    picks: { "edit-target": { tie: [/JSX element <h1> /u, /^None of these/u] } },
  });
  const lone = await single.run();
  expect(switchesOf(lone)).toMatchObject({ labels: [H1_LABEL, "Something not listed"], on: [] });
  expect(lone.pending!.state).toMatchObject({
    offered: [switchesOf(lone).key(H1_LABEL)],
    decisions: { "edit-target": expect.arrayContaining(["none"]) },
  });
  expect(
    (await single.answer(lone, { value: { targets: [switchesOf(lone).key(H1_LABEL)] } })).next,
  ).toEqual({ kind: "done" });
  expect(single.edits()).toEqual([HEADING_EDIT(single)]);

  // Tied template instances are asked in the same form.
  const instances = await elementEditHarness({
    instances: 2,
    picks: { "edit-target": { tie: [/^Banner0 /u, /^Banner1 /u] } },
  });
  expect(switchesOf(await instances.run())).toMatchObject({
    keys: ["i:n0", "i:n1", "not-listed"],
    labels: [
      "Banner0 (library:Banner) in src/banner0.tsx",
      "Banner1 (library:Banner) in src/banner1.tsx",
      "Something not listed",
    ],
    on: [],
  });
});

test("every tied target is a switch: five are five with no component question, and more than 64 leave the classifier", async () => {
  const five = await elementEditHarness({
    picks: {
      "edit-target": { tie: [/<h1> /u, /<button> /u, /<h2> /u, /<li> /u, /<span> /u] },
      "edit-label-site": "content",
    },
  });
  const asked = await five.run();
  expect(switchesOf(asked).labels).toEqual([
    '"Cell text" <span> in App (src/app.tsx)',
    H1_LABEL,
    BUTTON_LABEL,
    H2_LABEL,
    LI_LABEL,
    "Something not listed",
  ]);
  expect(switchesOf(asked).on).toEqual([]);
  expect(five.sent().flat()).not.toContain("edit-target-component");
  // Three of the five, each with the text change.
  const { key } = switchesOf(asked);
  const three = await five.answer(asked, {
    value: { targets: [key(H1_LABEL), key(BUTTON_LABEL), key(LI_LABEL)] },
  });
  expect(three.pending).toMatchObject({
    state: {
      kind: "element-scope",
      target: key(LI_LABEL),
      editTargets: [key(H1_LABEL), key(BUTTON_LABEL), key(LI_LABEL)],
    },
  });
  expect(five.mutate).not.toHaveBeenCalled();

  // 66 tied elements fit no form.
  const many = await elementEditHarness({
    files: MANY_FILES,
    picks: {
      "edit-target": {
        tie: Array.from({ length: 65 }, (_, index) => new RegExp(`>Item ${index}<`, "u")),
      },
    },
  });
  const outcome = await many.run();
  expect(outcome.next).toMatchObject(
    leaves(
      "unaskable",
      "66 things the request may change are too many to list in one question; nothing was saved",
    ),
  );
  expect(outcome.pending).toBeUndefined();
});

test("none of a shortlist that leaves elements out asks the component, then that component's elements, whose tie is the same form", async () => {
  // 250 template instances leave the target question room for four elements.
  const tiedElements = { tie: [/JSX element <h1> /u, /JSX element <button> /u] };
  const crowded = (picks: Readonly<Record<string, ScriptedPick>>) =>
    elementEditHarness({
      instances: 250,
      picks: { "edit-target": "none", "edit-target-component": /component App /u, ...picks },
    });
  const h = await crowded({ "edit-target-element": /JSX element <h1> /u });
  const outcome = await h.run();
  expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
  expect(h.sent().slice(3, 5)).toEqual([["edit-target-component"], ["edit-target-element"]]);
  const components = h.requests[3]!["edit-target-component"]!.criteria!;
  expect(
    Object.values(components)
      .filter((criterion) => criterion.startsWith("JSX elements written in component "))
      .map((criterion) => /component (\w+) /u.exec(criterion)![1])
      .sort(),
  ).toEqual(["App", "Looped", "Twice"]);
  // Only App's elements are offered next, under the keys the first question gave the ones it held.
  const elements = h.requests[4]!["edit-target-element"]!.criteria!;
  expect(Object.values(elements).some((criterion) => criterion.includes("src/parts.tsx"))).toBe(
    false,
  );
  const first = h.requests[2]!["edit-target"]!.criteria!;
  const shown = Object.keys(first).filter((id) => /^e\d+$/u.test(id));
  expect(shown).toHaveLength(4);
  expect(Object.keys(elements).length).toBeGreaterThan(shown.length + 1);
  for (const id of shown) if (id in elements) expect(elements[id]).toBe(first[id]);
  expect(shown.some((id) => id in elements)).toBe(true);
  expect(h.edits()).toEqual([HEADING_EDIT(h)]);
  // "None" of the components, and "none" where every element was shown, name no target.
  for (const none of [
    await crowded({ "edit-target-component": "none" }),
    await elementEditHarness({ picks: { "edit-target": "none" } }),
  ]) {
    expect((await none.run()).next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
        repair: { params: { reason: "no-target" } },
      },
    });
    expect(none.sent().flat()).not.toContain("edit-target-element");
    expect(none.mutate).not.toHaveBeenCalled();
  }
  // Tied elements of the component are the user's form. One pick is a chosen target: neither the
  // target nor the component question is read again, and it reaches a save.
  const tied = await crowded({ "edit-target-element": tiedElements, "edit-label-site": "content" });
  const asked = await tied.run();
  const { keys, key } = switchesOf(asked);
  expect(asked.pending).toMatchObject({
    form: { kind: "input", step: "targets" },
    state: {
      kind: "edit-targets",
      offered: keys.slice(0, 2),
      decisions: {
        "edit-target": "none",
        "edit-target-element": expect.arrayContaining(keys.slice(0, 2)),
      },
    },
  });
  expect(switchesOf(asked)).toMatchObject({
    labels: [H1_LABEL, BUTTON_LABEL, "Something not listed"],
    on: [],
  });
  const before = tied.sent().length;
  expect((await tied.answer(asked, { value: { targets: [key(H1_LABEL)] } })).next).toEqual({
    kind: "done",
  });
  expect(tied.sent().slice(before)).toEqual([
    roundOf(key(H1_LABEL)),
    ["review1-leftover", "review1-next"],
  ]);
  expect(tied.edits()).toEqual([HEADING_EDIT(tied)]);
  // Something not listed leaves the classifier, alone or beside a pick.
  for (const targets of [["not-listed"], [key(H1_LABEL), "not-listed"]]) {
    expect((await tied.answer(asked, { value: { targets } })).next, targets.join()).toMatchObject(
      leaves(
        "no-target",
        "the request changes something that is not among the collections, template instances and elements the classifier can change; nothing was saved",
      ),
    );
  }
  expect(tied.mutate).toHaveBeenCalledTimes(1);
  // Both picked are the chosen set.
  const both = await tied.answer(asked, { value: { targets: switchesOf(asked).keys.slice(0, 2) } });
  expect(both.next, both.summary).toEqual({ kind: "done" });
  expect(tied.sets().at(-1)).toEqual([
    says(tied.handle("<h1>"), "Welcome home!"),
    says(tied.handle("<button"), "Welcome home!"),
  ]);
  // Five tied are five switches, and 66 fit no form.
  const five = await crowded({
    "edit-target-element": { tie: [/<h1> /u, /<button> /u, /<h2> /u, /<li> /u, /<span> /u] },
  });
  expect(switchesOf(await five.run()).keys).toHaveLength(6);
  const many = await elementEditHarness({
    files: MANY_FILES,
    instances: 250,
    picks: {
      "edit-target": "none",
      "edit-target-component": /component App /u,
      "edit-target-element": {
        tie: Array.from({ length: 65 }, (_, index) => new RegExp(`>Item ${index}<`, "u")),
      },
    },
  });
  const unlistable = await many.run();
  expect(many.sent().at(-1)).toEqual(["edit-target-element"]);
  expect(unlistable.next).toMatchObject(
    leaves(
      "unaskable",
      "66 things the request may change are too many to list in one question; nothing was saved",
    ),
  );
  expect(unlistable.pending).toBeUndefined();
});

test("something not listed alone on a tied target question reads as none of these: what the form offered is declined, and the element classifier then names is a chosen target", async () => {
  // 250 template instances leave the target question room for four elements; the button is tied with "none of these".
  const crowded = (element: ScriptedPick) =>
    elementEditHarness({
      instances: 250,
      picks: {
        "edit-target": { tie: [/JSX element <button> /u, /^None of these/u] },
        "edit-target-component": /component App /u,
        "edit-target-element": element,
      },
    });
  /** The key the element question gives the element whose criterion `pattern` matches. */
  const offeredAs = (criteria: Record<string, string>, pattern: RegExp) =>
    Object.keys(criteria).find((key) => pattern.test(criteria[key]!));
  // An unsure none whose weight is the button's asks the same form; its "something not listed" declines it too.
  const weighed = await elementEditHarness({
    instances: 250,
    picks: {
      "edit-target": {
        weights: [
          [/^None of these/u, 0.45],
          [/JSX element <button> /u, 0.25],
        ],
      },
      "edit-target-component": /component App /u,
      "edit-target-element": /JSX element <h1> /u,
    },
  });
  const form = await weighed.run();
  expect(switchesOf(form).labels).toEqual([BUTTON_LABEL, "Something not listed"]);
  const reached = await weighed.answer(form, { value: { targets: ["not-listed"] } });
  expect([reached.next, reached.summary]).toEqual([
    { kind: "done" },
    `Changed ${H1_LABEL}: text: "Welcome home!"`,
  ]);
  expect(weighed.sent().slice(-4, -2)).toEqual([
    ["edit-target-component"],
    ["edit-target-element"],
  ]);

  const h = await crowded(/JSX element <h1> /u);
  const asked = await h.run();
  expect(switchesOf(asked).labels).toEqual([BUTTON_LABEL, "Something not listed"]);
  const button = switchesOf(asked).key(BUTTON_LABEL);
  expect(asked.pending!.state).toMatchObject({
    kind: "edit-targets",
    offered: [button],
    decisions: { "edit-target": expect.arrayContaining(["none"]) },
  });
  expect(
    Object.keys(h.requests[2]!["edit-target"]!.criteria!).filter((id) => /^e\d+$/u.test(id)),
  ).toHaveLength(4);
  const before = h.sent().length;
  // Beside a pick it leaves the classifier, and the classifier is asked nothing more.
  const beside = await h.answer(asked, { value: { targets: [button, "not-listed"] } });
  expect(beside.next).toMatchObject(
    leaves(
      "no-target",
      "the request changes something that is not among the collections, template instances and elements the classifier can change; nothing was saved",
    ),
  );
  expect(h.sent()).toHaveLength(before);
  // Alone: the component, then that component's elements but the declined button. The element classifier
  // names there is asked its own round under its key, as one pick of a form is, and saved.
  const outcome = await h.answer(asked, { value: { targets: ["not-listed"] } });
  expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
  const elements = h.requests[before + 1]!["edit-target-element"]!.criteria!;
  expect(Object.keys(elements)).not.toContain(button);
  expect(offeredAs(elements, /JSX element <button> /u)).toBeUndefined();
  const heading = offeredAs(elements, /JSX element <h1> /u)!;
  expect(h.sent().slice(before)).toEqual([
    ["edit-target-component"],
    ["edit-target-element"],
    roundOf(heading),
    ["review1-leftover", "review1-next"],
  ]);
  expect(h.requests[before + 2]![`${heading}-edit-cap-label`]!.instructions).toContain(
    `${ABOUT_ONE}the element ${H1_LABEL}, written as:\n<h1>Projects</h1>`,
  );
  expect(h.edits()).toEqual([HEADING_EDIT(h)]);

  // A tie among that component's elements is the form again, without the declined button. Its
  // "something not listed" leaves the classifier and its pick is saved.
  const tied = await crowded({ tie: [/JSX element <h1> /u, /JSX element <h2> /u] });
  const again = await tied.answer(await tied.run(), { value: { targets: ["not-listed"] } });
  expect(switchesOf(again).labels).toEqual([H1_LABEL, H2_LABEL, "Something not listed"]);
  expect(again.pending!.state).toMatchObject({
    kind: "edit-targets",
    decisions: { "edit-target": "none" },
  });
  expect(switchesOf(again).keys).not.toContain(button);
  expect(again.pending!.state).not.toHaveProperty("editTargets");
  // The stored question alone resumes the turn, as after a restart.
  const stored = {
    ...again,
    pending: JSON.parse(JSON.stringify(again.pending)) as NonNullable<
      ClassifierTurnOutcome["pending"]
    >,
  };
  expect(ownHelmClassifierPendingV2(stored.pending)).toEqual(stored.pending);
  expect((await tied.answer(stored, { value: { targets: ["not-listed"] } })).next).toMatchObject(
    leaves(
      "no-target",
      "the request changes something that is not among the collections, template instances and elements the classifier can change; nothing was saved",
    ),
  );
  expect(tied.mutate).not.toHaveBeenCalled();
  const resumed = tied.sent().length;
  expect(
    (await tied.answer(stored, { value: { targets: [switchesOf(again).key(H1_LABEL)] } })).next,
  ).toEqual({ kind: "done" });
  expect(tied.sent().slice(resumed)).toEqual([
    roundOf(switchesOf(again).key(H1_LABEL)),
    ["review1-leftover", "review1-next"],
  ]);
  expect(tied.edits()).toEqual([HEADING_EDIT(tied)]);

  // A later question of the element the replay reaches keeps it as the chosen target: its answer resumes keyed and asks the classifier nothing more.
  const looped = await crowded(/JSX element <li> /u);
  const scope = await looped.answer(await looped.run(), { value: { targets: ["not-listed"] } });
  const li = offeredAs(
    looped.requests.at(-3)!["edit-target-element"]!.criteria!,
    /JSX element <li> /u,
  )!;
  expect(scope.pending!.state).toMatchObject({
    kind: "element-scope",
    target: li,
    editTargets: [li],
    decisions: { "edit-target": "none", [`${li}-edit-cap-label`]: "yes" },
  });
  const kept = {
    ...scope,
    pending: JSON.parse(JSON.stringify(scope.pending)) as NonNullable<
      ClassifierTurnOutcome["pending"]
    >,
  };
  const asking = looped.sent().length;
  expect((await looped.answer(kept, { option: "all" })).next).toEqual({ kind: "done" });
  expect(looped.sent()).toHaveLength(asking);
  expect(looped.edits()).toEqual([
    ["nf-edit", says(looped.handle("<li"), "Welcome home!", "all").nfEdit, undefined],
  ]);
});

test("the element reached after a declined tied target gets only what the request asks of it, never the declined thing's change", async () => {
  // The request names two things and the classifier's own answers hold both changes. The button is tied with
  // "none of these", the user declines it, and the classifier then names the heading.
  const crossed = {
    instances: 250,
    message: 'make the title red and the button say "Go"',
    changes: ["color", "label"],
    about: [
      { thing: H1, changes: { color: 1 } },
      { thing: BUTTON, changes: { label: 1 } },
    ],
  } as const;
  const picks = {
    "edit-target": { tie: [/JSX element <button> /u, /^None of these/u] },
    "edit-target-component": /component App /u,
    "edit-target-element": /JSX element <h1> /u,
    ...RECOLOR,
  };
  const h = await elementEditHarness({ ...crossed, picks });
  const outcome = await h.answer(await h.run(), { value: { targets: ["not-listed"] } });
  // The text "Go" is not the heading's own: it saves only on the user's approval.
  expect(outcome.pending).toMatchObject({
    question: APPROVE_TEXT(H1_LABEL),
    form: { kind: "confirm", summary: 'text: "Go"; text color: red, mid (class text-red-500)' },
  });
  expect(h.mutate).not.toHaveBeenCalled();
  // The review may still send the whole request away for the part left undone.
  const reviewed = await elementEditHarness({
    ...crossed,
    picks: { ...picks, "review1-leftover": "unlisted" },
  });
  expect(
    (await reviewed.answer(await reviewed.run(), { value: { targets: ["not-listed"] } })).next,
  ).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
      repair: { params: { reason: "leftover" } },
    },
  });
  expect(reviewed.mutate).not.toHaveBeenCalled();
});

test("expression content is outside set label: classifier-then-agent hands off naming the element, classifier-only refuses", async () => {
  for (const route of ["classifier-then-agent", "classifier-only"] as const) {
    const h = await elementEditHarness({ picks: { "edit-target": /JSX element <h2> /u } });
    const outcome = await h.run({ route });
    const detail =
      "the text change does not apply to the element <h2> in App (src/app.tsx): its content is not one literal text; nothing was saved";
    if (route === "classifier-only") {
      expect(outcome.next).toMatchObject({
        kind: "refused",
        diagnostic: {
          code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
          fault: "user",
          message: expect.stringContaining(detail),
          repair: {
            id: "use-pi-for-uncovered",
            params: { reason: "unsupported-target", part: null },
          },
        },
      });
    } else
      expect(outcome.next).toMatchObject({
        kind: "handoff",
        prompt: expect.stringContaining(
          `KST_CLASSIFIER_REQUEST_UNCOVERED: Classifier request uncovered (unsupported-target); ${detail}`,
        ),
      });
    // The check precedes the review and the save.
    expect(h.sent().flat()).not.toContain("review1-leftover");
    expect(h.mutate).not.toHaveBeenCalled();
  }
});

const ELEMENT_CONFIRMATION = {
  assessmentId: `aa2_b3:${"e".repeat(32)}` as const,
  reasons: ["impact-gaps-relevant"] as [string],
};
test("an element edit held for misfit rows asks no yes/no: it ends coded, naming karst confirm --choices", async () => {
  const misfit = {
    id: "enum/todo/status/archived",
    kind: "enum",
    entity: "todo",
    field: "status",
    value: "archived",
    rows: 3,
    options: [{ action: "map-value", to: "done", rows: 3 }],
  };
  for (const reasons of [[], ["impact-gaps-relevant"]]) {
    const h = await elementEditHarness({
      picks: { "edit-target": /JSX element <h1> /u },
      result: () => ({
        status: "confirmation-required",
        savedBasis: undefined,
        confirmation: {
          assessmentId: ELEMENT_CONFIRMATION.assessmentId,
          reasons,
          misfits: [misfit],
          operationId: `ati1_b3:${"7".repeat(32)}`,
        } as never,
      }),
    });
    const outcome = await h.run();
    expect(outcome.pending, JSON.stringify(reasons)).toBeUndefined();
    expect(outcome.next).toEqual({
      kind: "refused",
      diagnostic: {
        code: "KST_CONFIRMATION_STALE",
        fault: "user",
        message: expect.stringContaining(`karst confirm ati1_b3:${"7".repeat(32)} --choices`),
        repair: { id: "reconfirm-pending-change", params: { reason: "person-only" } },
      },
    });
    expect(outcome.next.kind === "refused" && outcome.next.diagnostic.message).toContain(
      "(1 misfit)",
    );
    // One save; the held operation waits for the person, never for a relayed approval.
    expect(h.mutate).toHaveBeenCalledTimes(1);
  }
});

test("an element edit that needs approval asks, Approve resubmits the same edit with the confirmation, Reject and a moved head save nothing", async () => {
  const gated = () =>
    elementEditHarness({
      picks: { "edit-target": /JSX element <h1> /u },
      result: (request) =>
        request.confirmation !== undefined
          ? undefined
          : {
              status: "confirmation-required",
              savedBasis: undefined,
              confirmation: { ...ELEMENT_CONFIRMATION, operationId: "ti1_b3:element" } as never,
            },
    });
  const h = await gated();
  const asked = await h.run();
  expect(asked.next, asked.summary).toEqual({ kind: "pending" });
  const nfEdit = {
    operations: [
      { kind: "jsx.content.set", target: h.handle("<h1>"), content: text("Welcome home!") },
    ],
  };
  expect(asked.pending).toMatchObject({
    question: "Approve this change?",
    form: { kind: "confirm", summary: "impact-gaps-relevant" },
    state: {
      format: 6,
      kind: "element-approval",
      nfEdit,
      confirmation: ELEMENT_CONFIRMATION,
      interpretations: ['change "Projects" <h1> in App (src/app.tsx)', '  text: "Welcome home!"'],
    },
  });
  // The edit is in no draft, and its answer reads no catalog.
  expect((asked.pending!.state as { fingerprint: unknown }).fingerprint).toEqual({
    head: expect.any(String),
    draft: "clean",
  });
  const before = h.sent().length;
  const approved = await h.answer(asked, { confirm: true });
  expect([approved.next, approved.summary]).toEqual([{ kind: "done" }, "Saved after approval"]);
  expect(h.edits()).toEqual([
    ["nf-edit", nfEdit, undefined],
    ["nf-edit", nfEdit, ELEMENT_CONFIRMATION],
  ]);
  expect(h.mutate.mock.calls[1]![1].context.invocationId).not.toBe(
    h.mutate.mock.calls[0]![1].context.invocationId,
  );
  expect(h.sent()).toHaveLength(before);

  const rejected = await gated();
  const reject = await rejected.answer(await rejected.run(), { confirm: false });
  expect([reject.next, reject.summary]).toEqual([{ kind: "done" }, "Rejected; nothing was saved"]);
  expect(rejected.mutate).toHaveBeenCalledTimes(1);

  // The saved head moved since the question: the stored edit names nodes of the old head.
  const stale = await gated();
  const old = await stale.run();
  (stale.observed as { basis: unknown }).basis = {
    ...basis,
    snapshot: { ...basis.snapshot, revision: 4 },
  };
  expect((await stale.answer(old, { confirm: true })).next).toMatchObject({
    kind: "refused",
    diagnostic: { code: "KST_CLASSIFIER_QUESTION_STALE", repair: { params: { changed: "head" } } },
  });
  expect(stale.mutate).toHaveBeenCalledTimes(1);
  // A state that is not a closed element edit does not resume.
  const forged = {
    ...old.pending!,
    state: {
      ...(old.pending!.state as Record<string, JsonValue>),
      nfEdit: { operations: [{ kind: "jsx.replace", target: stale.handle("<h1>") }] },
    },
  };
  (stale.observed as { basis: unknown }).basis = basis;
  expect((await stale.answer({ ...old, pending: forged }, { confirm: true })).next).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_QUESTION_STALE",
      repair: { params: { changed: "unreadable" } },
    },
  });
  expect(stale.mutate).toHaveBeenCalledTimes(1);
});

test("the host's own guards decide: KST_EDIT_INSIDE_TEMPLATE_INSTANCE hands off naming the instance, KST_EDIT_SCOPE_AMBIGUOUS is the change-all question, an unsupported shape hands off, any other refusal is kept", async () => {
  const refusal = (code: string, id: string, params: Record<string, JsonValue>) => ({
    status: "refused" as const,
    savedBasis: undefined,
    diagnostics: [
      { code, fault: "user" as const, message: `${code} refused`, repair: { id, params } },
    ],
  });
  const picks = { "edit-target": /JSX element <h1> /u };
  const inside = await elementEditHarness({
    picks,
    result: () =>
      refusal("KST_EDIT_INSIDE_TEMPLATE_INSTANCE", "edit-template-instance", {
        instance: "i:owned",
        path: "src/app.tsx",
        name: "Owned",
      }),
  });
  expect((await inside.run({ route: "classifier-then-agent" })).next).toMatchObject({
    kind: "handoff",
    prompt: expect.stringContaining(
      'the element "Projects" <h1> in App (src/app.tsx) is inside template instance i:owned',
    ),
  });

  const repeated = await elementEditHarness({
    picks,
    result: (request) =>
      request.nfEdit?.scope === "all"
        ? undefined
        : refusal("KST_EDIT_SCOPE_AMBIGUOUS", "confirm-element-edit-scope", {
            path: "src/app.tsx",
            scope: "unknown",
            reason: "unresolved",
          }),
  });
  const asked = await repeated.run();
  expect(asked.pending!.state).toMatchObject({ kind: "element-scope" });
  expect((await repeated.answer(asked, { option: "all" })).next).toEqual({ kind: "done" });
  expect(repeated.edits().map(([, edit]) => (edit as { scope?: string }).scope)).toEqual([
    undefined,
    "all",
  ]);

  // A text or a shape the NF operation does not take is outside the classifier: Pi's on classifier-then-agent, a refusal on classifier-only.
  for (const [code, id] of [
    ["KST_EDIT_OPERATION_REFUSED", "fix-nf-operation"],
    ["KST_SOURCE_OPERATION_INAPPLICABLE", "fix-source-operation"],
  ] as const)
    for (const route of ["classifier-then-agent", "classifier-only"] as const) {
      const shape = await elementEditHarness({
        picks,
        result: () => refusal(code, id, { reason: "unsupported-construct", path: "src/app.tsx" }),
      });
      const outcome = await shape.run({ route });
      const detail = `the host cannot make this change to the element "Projects" <h1> in App (src/app.tsx): ${code} refused; nothing was saved`;
      if (route === "classifier-only")
        expect(outcome.next, code).toMatchObject({
          kind: "refused",
          diagnostic: {
            code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
            message: expect.stringContaining(detail),
            repair: { params: { reason: "unsupported-target" } },
          },
        });
      else
        expect(outcome.next, code).toMatchObject({
          kind: "handoff",
          prompt: expect.stringContaining(detail),
        });
      expect(shape.mutate, code).toHaveBeenCalledTimes(1);
    }
  // A stale basis is not a shape: the host's coded refusal is the turn's.
  const stale = refusal("KST_SOURCE_TARGET_STALE", "reread-source-basis", {
    index: 0,
    reason: "node-handle",
    path: "src/app.tsx",
  });
  const refused = await elementEditHarness({ picks, result: () => stale });
  expect((await refused.run({ route: "classifier-then-agent" })).next).toEqual({
    kind: "refused",
    diagnostic: stale.diagnostics[0],
  });
});

// Set color and set size. The planner's own cases are in `classifier-class-effects.test.ts`.
const TEXT_NOTE =
  "The text color is unchanged, so check that it still reads well on the new background.";
const SAVE = /JSX element <Button> [^\n]*\n?[^\n]*>Save</u;
const PUBLISH = /JSX element <Button> [^\n]*\n?[^\n]*>Publish</u;
const colored = (
  target: ScriptedPick,
  hue: string,
  shade?: string,
  role = "background",
): Readonly<Record<string, ScriptedPick>> => ({
  "edit-target": target,
  "edit-color-role": role,
  "edit-color-hue": hue,
  ...(shade === undefined ? {} : { "edit-color-shade": shade }),
});
const sized = (
  role: string,
  direction = "bigger",
  amount = "one",
): Readonly<Record<string, ScriptedPick>> => ({
  "edit-size-role": role,
  "edit-size-direction": direction,
  "edit-size-amount": amount,
});
const property = (target: unknown, name: string, value: string) => ({
  kind: "jsx.property.set",
  target,
  name,
  valueExpression: JSON.stringify(value),
});

test("the edit round asks the color and the size in plain words, each list closed by none of these; a tied argument is the user's to pick", async () => {
  const h = await elementEditHarness({
    files: STYLED_FILES,
    changes: ["color"],
    message: "make the Save button red",
    picks: {
      ...colored(SAVE, "red", "mid"),
      "edit-color-role": { tie: [/^The background:/u, /^The text:/u] },
    },
  });
  const asked = await h.run();
  expect(h.sent()[2]).toEqual(EDIT_ROUND_IDS);
  const round = h.requests[2]!;
  const keys = (id: string) => Object.keys(round[id]!.criteria!);
  expect(h.states[1]).not.toHaveProperty("changes");
  expect(h.states[2]!.changes).toHaveLength(7);
  expect(keys("edit-color-role")).toEqual(["background", "text", "border", "none"]);
  // One list for the three roles: the palette, black and white, and every theme color any role offers.
  const hue = keys("edit-color-hue");
  expect(hue).toEqual(
    expect.arrayContaining(["red", "slate", "black", "theme-background", "theme-border"]),
  );
  expect(hue).toHaveLength(26 + 2 + 21 + 1);
  expect(hue.at(-1)).toBe("none");
  expect(keys("edit-color-shade")).toEqual([
    "very-light",
    "light",
    "mid",
    "dark",
    "very-dark",
    "same",
    "none",
  ]);
  // The request's own word for the color: its phrases, closed by none.
  expect(round["edit-color-word"]!.criteria).toMatchObject({ s0: '"Save"' });
  expect(keys("edit-color-word").at(-1)).toBe("none");
  expect(keys("edit-size-role")).toEqual(["text", "element", "none"]);
  expect(keys("edit-size-direction")).toEqual(["bigger", "smaller", "none"]);
  expect(keys("edit-size-amount")).toEqual(["one", "two", "three", "none"]);
  // The classifier could not tell the background from the text: the user is asked in the lists' short labels, and the pick resumes.
  expect(asked.pending).toMatchObject({
    question: "Which did you mean for the part that changes color?",
    state: { kind: "tie", question: "edit-color-role" },
  });
  expect(optionsOf(asked)).toEqual([
    { key: "background", label: "background" },
    { key: "text", label: "text" },
  ]);
  const picked = await h.answer(asked, { option: "text" });
  expect([picked.next, picked.summary]).toEqual([
    { kind: "done" },
    'Changed "Save" <Button> in App (src/app.tsx): text color: red, mid (class text-red-500)',
  ]);
  expect(h.edits()).toEqual([
    [
      "nf-edit",
      { operations: [property(h.handle("<Button>"), "class", "text-red-500")] },
      undefined,
    ],
  ]);
});

/** STYLED_FILES with a destructive Save, whose swap to `default` changes colors only. */
const DESTRUCTIVE_SAVE_FILES = [
  {
    path: "src/app.tsx",
    source: STYLED_FILES[0]!.source.replace(
      "<Button>Save</Button>",
      '<Button variant="destructive">Save</Button>',
    ),
  },
];

test("a background color on a catalog Button is written where its color comes from, and the user is told which other color stays or changes", async () => {
  for (const [name, message, picks, nth, operations, line, note] of [
    // A class at the use holds the color: it is replaced, and the variant that gives the same color is not used.
    [
      "replaced",
      "make the Publish button red",
      colored(PUBLISH, "red", "same"),
      1,
      [["class", "bg-red-500 px-8"]],
      'Changed "Publish" <Button> in App (src/app.tsx): background color: red, as light or dark as now (class bg-red-500)',
      TEXT_NOTE,
    ],
    // The component holds it and one variant gives exactly the asked theme color, differing in colors only. A theme color has no shade: that answer is not read.
    [
      "variant",
      "make the Save button primary",
      colored(SAVE, "theme-primary"),
      0,
      [["variant", "default"]],
      'Changed "Save" <Button> in App (src/app.tsx): background color: the theme color primary (variant="default")',
      "Its text color and border color also change.",
    ],
    // `destructive` is a tint (`bg-destructive/12`), so no variant gives the theme color itself.
    [
      "tint",
      "make the Save button destructive",
      colored(SAVE, "theme-destructive"),
      0,
      [["class", "bg-destructive hover:bg-destructive/85"]],
      'Changed "Save" <Button> in App (src/app.tsx): background color: the theme color destructive (class bg-destructive hover:bg-destructive/85)',
      TEXT_NOTE,
    ],
    // No variant gives a palette color: the base class and the component's hover class are added.
    [
      "added",
      "make the Save button red",
      colored(SAVE, "red", "mid"),
      0,
      [["class", "bg-red-500 hover:bg-red-500/85"]],
      'Changed "Save" <Button> in App (src/app.tsx): background color: red, mid (class bg-red-500 hover:bg-red-500/85)',
      TEXT_NOTE,
    ],
    // Crimson is the classifier's answer of red and dark; the line names the request's word, so the review reads it beside the listed color.
    [
      "crimson",
      "make the Save button crimson",
      { ...colored(SAVE, "red", "dark"), "edit-color-word": /^"crimson"$/u },
      0,
      [["class", "bg-red-700 hover:bg-red-700/85"]],
      'Changed "Save" <Button> in App (src/app.tsx): background color: "crimson" as red, dark (class bg-red-700 hover:bg-red-700/85)',
      TEXT_NOTE,
    ],
    // The classifier's likeliest of tied phrases words the line: it is never the user's question.
    [
      "tied word",
      "make the Save button crimson",
      {
        ...colored(SAVE, "red", "dark"),
        "edit-color-word": { tie: [/^"crimson"$/u, /^"button crimson"$/u] },
      },
      0,
      [["class", "bg-red-700 hover:bg-red-700/85"]],
      'Changed "Save" <Button> in App (src/app.tsx): background color: "crimson" as red, dark (class bg-red-700 hover:bg-red-700/85)',
      TEXT_NOTE,
    ],
    // A word that names the listed color adds nothing.
    [
      "dark red",
      "make the Save button dark red",
      { ...colored(SAVE, "red", "dark"), "edit-color-word": /^"dark red"$/u },
      0,
      [["class", "bg-red-700 hover:bg-red-700/85"]],
      'Changed "Save" <Button> in App (src/app.tsx): background color: red, dark (class bg-red-700 hover:bg-red-700/85)',
      TEXT_NOTE,
    ],
  ] as const) {
    const files = name === "variant" ? DESTRUCTIVE_SAVE_FILES : STYLED_FILES;
    const h = await elementEditHarness({ files, changes: ["color"], message, picks });
    const outcome = await h.run();
    expect([outcome.next, outcome.summary], name).toEqual([{ kind: "done" }, `${line}. ${note}`]);
    expect(h.edits(), name).toEqual([
      [
        "nf-edit",
        {
          operations: operations.map(([property_, value]) =>
            property(h.handle("<Button", nth), property_, value),
          ),
        },
        undefined,
      ],
    ]);
    // The note is an interpretation line, which the review reads with the change.
    const lines = (outcome.trace as { interpretations: string[] }).interpretations;
    expect(lines.slice(2), name).toEqual([`  note: ${note}`]);
    expect(h.states.at(-1)!.built, name).toEqual(lines);
  }
});

test("a computed class is outside set color: classifier-then-agent hands off naming the element, classifier-only refuses", async () => {
  for (const route of ["classifier-then-agent", "classifier-only"] as const) {
    const h = await elementEditHarness({
      files: STYLED_FILES,
      changes: ["color"],
      message: "make the Share button red",
      picks: colored(/JSX element <Button> [^\n]*\n?[^\n]*>Share</u, "red", "mid"),
    });
    const outcome = await h.run({ route });
    const detail =
      'the color change does not apply to the element "Share" <Button> in App (src/app.tsx): its class is computed, not written as one literal text; nothing was saved';
    if (route === "classifier-only")
      expect(outcome.next).toMatchObject({
        kind: "refused",
        diagnostic: {
          code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
          message: expect.stringContaining(detail),
          repair: { id: "use-pi-for-uncovered", params: { reason: "unsupported-target" } },
        },
      });
    else
      expect(outcome.next).toMatchObject({
        kind: "handoff",
        prompt: expect.stringContaining(
          `KST_CLASSIFIER_REQUEST_UNCOVERED: Classifier request uncovered (unsupported-target); ${detail}`,
        ),
      });
    expect(h.sent().flat()).not.toContain("review1-leftover");
    expect(h.mutate).not.toHaveBeenCalled();
  }
});

test("bigger is the element's size variant or its text's font size, as the classifier reads the request; with a color and a text it is one edit", async () => {
  // Three steps from Button's default size overshoot its sizes: the edit lands on the largest, and the line says what was written.
  const whole = await elementEditHarness({
    files: STYLED_FILES,
    changes: ["size"],
    message: "make the Save button huge",
    picks: { "edit-target": SAVE, ...sized("element", "bigger", "three") },
  });
  expect((await whole.run()).summary).toBe(
    'Changed "Save" <Button> in App (src/app.tsx): element size: 1 step bigger, the largest size of Button (size="lg")',
  );
  expect(whole.edits()).toEqual([
    ["nf-edit", { operations: [property(whole.handle("<Button>"), "size", "lg")] }, undefined],
  ]);
  const letters = await elementEditHarness({
    files: STYLED_FILES,
    changes: ["size"],
    message: "make the Save button's text much bigger",
    picks: { "edit-target": SAVE, ...sized("text", "bigger", "two") },
  });
  expect((await letters.run()).summary).toBe(
    'Changed "Save" <Button> in App (src/app.tsx): text size: 2 steps bigger (class text-xl)',
  );
  expect(letters.edits()).toEqual([
    [
      "nf-edit",
      { operations: [property(letters.handle("<Button>"), "class", "text-xl")] },
      undefined,
    ],
  ]);

  // The text, the color and the size in one submission. Color and size both write `class`: the size steps from the class as the color leaves it.
  const all = await elementEditHarness({
    files: STYLED_FILES,
    changes: ["label", "color", "size"],
    message: 'make the Publish button red with smaller text and make it say "Ship it"',
    picks: { ...colored(PUBLISH, "red", "same"), ...sized("text", "smaller") },
  });
  const outcome = await all.run();
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    'Changed "Publish" <Button> in App (src/app.tsx): text: "Ship it", ' +
      `background color: red, as light or dark as now (class bg-red-500), text size: 1 step smaller (class text-sm). ${TEXT_NOTE}`,
  ]);
  const publish = all.handle("<Button", 1);
  expect(all.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          property(publish, "class", "bg-red-500 px-8 text-sm"),
          { kind: "jsx.content.set", target: publish, content: text("Ship it") },
        ],
      },
      undefined,
    ],
  ]);
  // A color through the variant and a size through the size variant are two properties of the same edit.
  const variants = await elementEditHarness({
    files: DESTRUCTIVE_SAVE_FILES,
    changes: ["color", "size"],
    message: "make the Save button primary and smaller",
    picks: { ...colored(SAVE, "theme-primary"), ...sized("element", "smaller") },
  });
  expect((await variants.run()).next).toEqual({ kind: "done" });
  expect(variants.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          property(variants.handle('<Button variant="destructive">'), "variant", "default"),
          property(variants.handle('<Button variant="destructive">'), "size", "sm"),
        ],
      },
      undefined,
    ],
  ]);
});

test("an element classifier settles on beside look-alikes the request does not tell apart is the user's form; the words that name one make it the classifier's", async () => {
  const ORDERS = /JSX element <CardTitle> [^\n]*\n?[^\n]*>Orders</u;
  const TITLES = [
    '"Orders" <CardTitle> in App (src/app.tsx)',
    '"Invoices" <CardTitle> in App (src/app.tsx)',
    "Something not listed",
  ];
  // The live ambiguous title: the classifier picks one of two card titles the request does not name.
  const picked = await elementEditHarness({
    files: STYLED_FILES,
    changes: ["color"],
    message: "make the card title red",
    picks: colored(ORDERS, "red", "mid", "text"),
  });
  const asked = await picked.run();
  expect(switchesOf(asked), asked.summary).toMatchObject({ labels: TITLES, on: [] });
  expect(picked.mutate).not.toHaveBeenCalled();
  // The user's pick is the target: it is not asked again.
  const invoices = await picked.answer(asked, { value: { targets: [switchesOf(asked).keys[1]!] } });
  expect([invoices.next, invoices.summary]).toEqual([
    { kind: "done" },
    'Changed "Invoices" <CardTitle> in App (src/app.tsx): text color: red, mid (class text-red-500)',
  ]);
  // A tie of none and one title is settled on that title, so the other is offered beside it; the one the request names first.
  const tied = await elementEditHarness({
    files: STYLED_FILES,
    changes: ["color"],
    message: "make the Invoices card title red",
    picks: { ...colored({ tie: [ORDERS, /^None of these/u] }, "red", "mid", "text") },
  });
  expect(switchesOf(await tied.run())).toMatchObject({
    labels: [TITLES[1], TITLES[0], TITLES[2]],
    on: [],
  });
  // The request names the title it picks, and not the other: the classifier's pick stands.
  const named = await elementEditHarness({
    files: STYLED_FILES,
    changes: ["color"],
    message: "make the Orders title red",
    picks: colored(ORDERS, "red", "mid", "text"),
  });
  expect((await named.run()).summary).toBe(
    'Changed "Orders" <CardTitle> in App (src/app.tsx): text color: red, mid (class text-red-500)',
  );
  // One yes and a count of one settle on the title as the classifier's pick does, so its look-alike is offered too.
  const ORDERS_THING = /The thing: the element "Orders" <CardTitle> /u;
  const counted = await severalHarness([[ORDERS_THING, 1]], "one", {
    files: STYLED_FILES,
    changes: ["color"],
    message: "make the card title red",
    picks: colored(ORDERS, "red", "mid", "text"),
  });
  expect(switchesOf(await counted.run())).toMatchObject({ labels: TITLES, on: [] });
  // A second innermost yes answer the look-alikes do not account for is a switch of that form too,
  // switched on: answering the form skips the pick's cross-check, so it may not drop it.
  const RECENT = '"Recent" <h2> in App (src/app.tsx)';
  const second = await severalHarness(
    [
      [ORDERS_THING, 1],
      [/The thing: the element "Recent" <h2> /u, 1],
    ],
    "one",
    {
      files: STYLED_FILES,
      changes: ["color"],
      message: "make the card title red and the Recent heading bigger",
      picks: colored(ORDERS, "red", "mid", "text"),
    },
  );
  expect(switchesOf(await second.run())).toMatchObject({
    labels: [TITLES[0], TITLES[1], RECENT, TITLES[2]],
    on: [RECENT],
  });
  expect(second.mutate).not.toHaveBeenCalled();
});

// Buttons, one rendered as a link; a dropdown trigger rendered as a Button, its `as` past the
// candidate excerpt's 240 characters; a plain trigger; a trigger whose `as` is a prop read; a link;
// and a card title. In src/share.tsx, triggers rendered as the catalog Button through the
// project's own modules (src/ui.ts exports it as a `const`, src/kit.ts re-exports that) and
// through an import alias, and elements whose tag is the catalog Button by an alias or a project
// `const`. In src/extra.tsx, what names no catalog component: a project component named `Button`,
// a project component in `as`, and a `const` assigned a call. Namespace imports are not admitted
// (KST_IMPORT_EXPORT_FORM_UNSUPPORTED).
const RENDERED_AS_FILES = [
  {
    path: "src/ui.ts",
    source: `import { Button as CatalogButton } from "karst/catalog";
export const Button = CatalogButton;
`,
  },
  {
    path: "src/kit.ts",
    source: `export { Button } from "./ui";
`,
  },
  {
    path: "src/share.tsx",
    source: `import { Button as Action, DropdownMenu, DropdownMenuTrigger } from "karst/catalog";
import { Button } from "./kit";
import { Button as Direct } from "./ui";
export function Share() {
  return <DropdownMenu>
    <DropdownMenuTrigger as={Button}>Share</DropdownMenuTrigger>
    <DropdownMenuTrigger as={Direct}>Copy</DropdownMenuTrigger>
    <DropdownMenuTrigger as={Action}>Print</DropdownMenuTrigger>
    <Action>Save</Action>
    <Direct>Send</Direct>
  </DropdownMenu>;
}
`,
  },
  {
    path: "src/local.tsx",
    source: `export function Button(props: { children?: string }) {
  return <span>{props.children}</span>;
}
`,
  },
  {
    path: "src/extra.tsx",
    source: `import { Button as CatalogButton, DropdownMenu, DropdownMenuTrigger } from "karst/catalog";
import { Button } from "./local";
function withX<T>(component: T): T {
  return component;
}
const Wrapped = withX(CatalogButton);
export function Fancy(props: { children?: string }) {
  return <span>{props.children}</span>;
}
export function Extra() {
  return <DropdownMenu>
    <Button>Local</Button>
    <DropdownMenuTrigger as={Fancy}>Fancy</DropdownMenuTrigger>
    <DropdownMenuTrigger as={Wrapped}>Wrapped</DropdownMenuTrigger>
  </DropdownMenu>;
}
`,
  },
  {
    path: "src/app.tsx",
    source: `import { Button, CardTitle, DropdownMenu, DropdownMenuTrigger } from "karst/catalog";
export function Menu(props: { as?: string }) {
  return <DropdownMenu>
    <CardTitle as={props.as}>Options</CardTitle>
    <DropdownMenuTrigger as={props.as}>Menu</DropdownMenuTrigger>
  </DropdownMenu>;
}
export function App() {
  return <main>
    <CardTitle>Account</CardTitle>
    <Button variant="secondary">Github</Button>
    <Button as="a" href="/login">Login</Button>
    <a href="/docs">Docs</a>
    <DropdownMenu>
      <DropdownMenuTrigger class="${"px-2 ".repeat(60)}" as={Button} variant="secondary">More</DropdownMenuTrigger>
    </DropdownMenu>
    <DropdownMenu><DropdownMenuTrigger>Plain</DropdownMenuTrigger></DropdownMenu>
  </main>;
}
`,
  },
];
test("a chosen element's look-alikes are the elements that render as it does: the catalog component their `as` or tag names, else their tag", async () => {
  // The action-slots A/B's s-3: "the secondary button" meant a DropdownMenuTrigger rendered as a
  // Button too, which a form of the Button tag alone left out.
  const labelled = (text: string, tag: string, component = "App") =>
    `"${text}" <${tag}> in ${component} (src/${component === "App" || component === "Menu" ? "app" : component.toLowerCase()}.tsx)`;
  const BUTTONS = [
    labelled("Github", "Button"),
    labelled("Login", "Button"),
    labelled("More", "DropdownMenuTrigger"),
    labelled("Share", "DropdownMenuTrigger", "Share"),
    labelled("Copy", "DropdownMenuTrigger", "Share"),
    labelled("Print", "DropdownMenuTrigger", "Share"),
    labelled("Save", "Action", "Share"),
    labelled("Send", "Direct", "Share"),
    "Something not listed",
  ];
  const TRIGGERS = [
    labelled("Menu", "DropdownMenuTrigger", "Menu"),
    labelled("Plain", "DropdownMenuTrigger"),
    labelled("Fancy", "DropdownMenuTrigger", "Extra"),
    labelled("Wrapped", "DropdownMenuTrigger", "Extra"),
    "Something not listed",
  ];
  for (const [pick, labels] of [
    // A Button's look-alikes: the Buttons and the trigger rendered as a Button, whose `as` the
    // module's syntax gives past the excerpt. `as="a"` names no catalog component, so the Button
    // rendered as a link is a Button and the link is not alike.
    [/JSX element <Button> [^\n]*\n?[^\n]*>Github</u, BUTTONS],
    [/JSX element <Button> [^\n]*\n?[^\n]*>Login</u, BUTTONS],
    [/JSX element <DropdownMenuTrigger> [^\n]*\n?[^\n]*px-2/u, BUTTONS],
    // `as` names the catalog Button through the project's modules, one or two deep, and
    // through an import alias.
    [/JSX element <DropdownMenuTrigger> [^\n]*\n?[^\n]*>Share</u, BUTTONS],
    [/JSX element <DropdownMenuTrigger> [^\n]*\n?[^\n]*>Copy</u, BUTTONS],
    [/JSX element <DropdownMenuTrigger> [^\n]*\n?[^\n]*>Print</u, BUTTONS],
    // A tag that names the catalog Button through an alias or a project `const` is a Button; a
    // project component named `Button` is not one (the Local button is in no Button form).
    [/JSX element <Action> [^\n]*\n?[^\n]*>Save</u, BUTTONS],
    [/JSX element <Direct> [^\n]*\n?[^\n]*>Send</u, BUTTONS],
    // A trigger rendered as what a prop holds renders as its own tag: alike to the plain trigger,
    // not to the card title rendered as the same prop.
    [/JSX element <DropdownMenuTrigger> [^\n]*\n?[^\n]*>Plain</u, TRIGGERS],
    // A project component in `as` and a `const` assigned a call name no catalog component: the
    // trigger renders as its tag.
    [/JSX element <DropdownMenuTrigger> [^\n]*\n?[^\n]*>Fancy</u, TRIGGERS],
    [/JSX element <DropdownMenuTrigger> [^\n]*\n?[^\n]*>Wrapped</u, TRIGGERS],
  ] as const) {
    const h = await elementEditHarness({
      files: RENDERED_AS_FILES,
      changes: ["size"],
      message: "make the secondary button bigger",
      picks: { "edit-target": pick, ...sized("element") },
    });
    const asked = await h.run();
    expect(switchesOf(asked), `${String(pick)}: ${asked.summary}`).toMatchObject({
      labels,
      on: [],
    });
    expect(h.mutate).not.toHaveBeenCalled();
  }
});

test("a request word that names another element's component and not the one settled on makes them look-alikes: the user's form of the nearest such elements", async () => {
  // The action-slots A/B's c-4: "the Report an issue description text" settled on the
  // Description field's text area; the card's CardDescription is as good a reading.
  const files = [
    {
      path: "src/app.tsx",
      source: `import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Label, TextField, TextFieldTextArea } from "karst/catalog";
export function App() {
  return <main>
    <Card>
      <CardHeader>
        <CardTitle>Report an issue</CardTitle>
        <CardDescription>What area are you having problems with?</CardDescription>
      </CardHeader>
      <CardContent>
        <div>
          <Label for="description">Description</Label>
          <TextField>
            <TextFieldTextArea id="description" placeholder="Please include all information." />
          </TextField>
        </div>
        <Button>Submit</Button>
      </CardContent>
    </Card>
    <Card>
      <CardHeader>
        <CardTitle>Payments</CardTitle>
        <CardDescription>Add a new payment method.</CardDescription>
      </CardHeader>
    </Card>
    <Card>
      <CardHeader>
        <CardTitle>Welcome</CardTitle>
      </CardHeader>
    </Card>
    <Button>Save</Button>
  </main>;
}
`,
    },
  ] as unknown as ElementFiles;
  const area = await elementEditHarness({
    files,
    changes: ["size"],
    message: "make the Report an issue description text smaller",
    picks: { "edit-target": /JSX element <TextFieldTextArea> /u, ...sized("text", "smaller") },
  });
  const asked = await area.run();
  // The other card's description shares less of the text area's holders: it is not listed.
  expect(switchesOf(asked), asked.summary).toMatchObject({
    labels: [
      '"What area are you having problems with?" <CardDescription> in App (src/app.tsx)',
      "<TextFieldTextArea> in App (src/app.tsx)",
      "Something not listed",
    ],
    on: [],
  });
  expect(area.mutate).not.toHaveBeenCalled();
  // The word names the element settled on (its text, "Description"), a holder's component
  // explains it ("card"), it names a part of the element ("text", "label"), it is a stop word
  // beside a name ("to"), or it is not beside one of the element's own names ("Card details"
  // after "to"): no form. The change answered is a size; only the request's words differ.
  for (const [message, pick] of [
    ["make the Description label smaller", /JSX element <Label> [^\n]*\n?[^\n]*>Description</u],
    ["make the Submit button in the card smaller", /JSX element <Button> [^\n]*\n?[^\n]*>Submit</u],
    ["make the Submit button text white", /JSX element <Button> [^\n]*\n?[^\n]*>Submit</u],
    ["change the Submit button text to Send", /JSX element <Button> [^\n]*\n?[^\n]*>Submit</u],
    ["change the Submit button label to Send", /JSX element <Button> [^\n]*\n?[^\n]*>Submit</u],
    ["rename the Save button to Card details", /JSX element <Button> [^\n]*\n?[^\n]*>Save</u],
    ["rename the Save button to 'Card details'", /JSX element <Button> [^\n]*\n?[^\n]*>Save</u],
    ["make the welcome title text bigger", /JSX element <CardTitle> [^\n]*\n?[^\n]*>Welcome</u],
  ] as const) {
    const h = await elementEditHarness({
      files,
      changes: ["size"],
      message,
      picks: { "edit-target": pick, ...sized("text", "smaller") },
    });
    const done = await h.run();
    expect(done.pending, `${message}: ${done.summary}`).toBeUndefined();
  }
});

test("a word naming one of the element's own variants, or how its text is written, names no look-alike", async () => {
  const files = [
    {
      path: "src/app.tsx",
      source: `import { Button, Link } from "karst/catalog";
export function App() {
  return <main>
    <Button>Submit</Button>
    <Link href="/docs">Docs</Link>
  </main>;
}
`,
    },
  ] as unknown as ElementFiles;
  const SUBMIT = /JSX element <Button> [^\n]*\n?[^\n]*>Submit</u;
  // "link" is a Button variant, not the Link beside it.
  const h = await elementEditHarness({
    files,
    changes: ["size"],
    message: "make the Submit button link style",
    picks: { "edit-target": SUBMIT, ...sized("text", "smaller") },
  });
  const done = await h.run();
  expect(done.pending, done.summary).toBeUndefined();
  // "style" and "case" say how its text is written, beside elements whose tags end in them.
  const pick = { key: "e0", tag: "Button", within: [], text: "Submit", holderTags: [] };
  const others = [
    pick,
    { key: "e1", tag: "ListStyle", within: [] },
    { key: "e2", tag: "TextCase", within: [] },
    { key: "e3", tag: "CardFooter", within: [] },
  ];
  for (const message of ["make the Submit button style bold", "put the Submit button case upper"])
    expect(classifierWordRivals(message, pick, others), message).toEqual([]);
  // Another word there still names its element.
  expect(classifierWordRivals("move the Submit button footer", pick, others)).toEqual(["e3"]);
});

test("an unsure none over listed look-alikes is the user's form of the tags its answer weighs most; a sure none refuses", async () => {
  const CARD_TITLE = (text: string) =>
    new RegExp(`JSX element <CardTitle> [^\\n]*\\n?[^\\n]*>${text}<`, "u");
  // The live worked example: none leads, the h2 is the likeliest element, and the card titles together weigh more.
  // A tag within the margin of the heaviest is offered after it; one further off is not.
  const TITLES = [
    '"Orders" <CardTitle> in App (src/app.tsx)',
    '"Invoices" <CardTitle> in App (src/app.tsx)',
    "Something not listed",
  ];
  const RECENT = '"Recent" <h2> in App (src/app.tsx)';
  const weights = (h2: number) => ({
    weights: [
      [/^None of these/u, 0.4],
      [/JSX element <h2> /u, h2],
      [CARD_TITLE("Orders"), 0.15],
      [CARD_TITLE("Invoices"), 0.15],
    ] as const,
  });
  const near = await elementEditHarness({
    files: STYLED_FILES,
    changes: ["color"],
    message: "make the card title red",
    picks: colored(weights(0.2), "red", "mid", "text"),
  });
  expect(switchesOf(await near.run())).toMatchObject({
    labels: [TITLES[0], TITLES[1], RECENT, TITLES[2]],
    on: [],
  });
  // A tie of none and the h2 is the same unsure none.
  const tied = await elementEditHarness({
    files: STYLED_FILES,
    changes: ["color"],
    message: "make the card title red",
    picks: colored(
      {
        weights: [
          [/^None of these/u, 0.33],
          [/JSX element <h2> /u, 0.21],
          [CARD_TITLE("Orders"), 0.12],
          [CARD_TITLE("Invoices"), 0.1],
        ],
      },
      "red",
      "mid",
      "text",
    ),
  });
  expect(switchesOf(await tied.run())).toMatchObject({
    labels: [TITLES[0], TITLES[1], RECENT, TITLES[2]],
    on: [],
  });
  // A tied element is offered though its tag weighs less than the heaviest by more than the margin.
  const BUTTON = (text: string) =>
    new RegExp(`JSX element <Button> [^\\n]*\\n?[^\\n]*>${text}<`, "u");
  const outweighed = await elementEditHarness({
    files: STYLED_FILES,
    changes: ["color"],
    message: "make it red",
    picks: colored(
      {
        weights: [
          [/^None of these/u, 0.3],
          [/JSX element <h2> /u, 0.16],
          [BUTTON("Save"), 0.12],
          [BUTTON("Publish"), 0.12],
          [BUTTON("Share"), 0.12],
          [BUTTON("Open"), 0.12],
        ],
      },
      "red",
      "mid",
      "text",
    ),
  });
  expect(switchesOf(await outweighed.run()).labels).toContain(RECENT);
  // A tied element the request singles out keeps its own form of one switch.
  const named = await elementEditHarness({
    files: STYLED_FILES,
    changes: ["color"],
    message: "make the Invoices card title red",
    picks: colored(
      {
        weights: [
          [/^None of these/u, 0.35],
          [CARD_TITLE("Invoices"), 0.25],
          [CARD_TITLE("Orders"), 0.05],
        ],
      },
      "red",
      "mid",
      "text",
    ),
  });
  expect(switchesOf(await named.run())).toMatchObject({ labels: [TITLES[1], TITLES[2]], on: [] });
  const unsure = await elementEditHarness({
    files: STYLED_FILES,
    changes: ["color"],
    message: "make the card title red",
    picks: colored(weights(0.1), "red", "mid", "text"),
  });
  const asked = await unsure.run();
  expect(switchesOf(asked), asked.summary).toMatchObject({ labels: TITLES, on: [] });
  const saved = await unsure.answer(asked, { value: { targets: [switchesOf(asked).keys[0]!] } });
  expect([saved.next, saved.summary]).toEqual([
    { kind: "done" },
    'Changed "Orders" <CardTitle> in App (src/app.tsx): text color: red, mid (class text-red-500)',
  ]);
  // "Something not listed" declines the form, as on a tie: the form is not offered again, and
  // with every element listed in the target question nothing is left to look for.
  const sent = unsure.sent().length;
  const declined = await unsure.answer(asked, { value: { targets: ["not-listed"] } });
  expect(declined.next).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
      repair: { params: { reason: "no-target" } },
    },
  });
  expect(unsure.sent()).toHaveLength(sent);
  // A run nobody can answer is not asked: the turn goes on as for a sure none.
  const generation = {
    kind: "generate",
    origin: "application",
    instructions: "run",
    runLine: "The run cannot ask.",
  } as const;
  expect((await unsure.run({ mode: "generation", generation })).next).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
      repair: { params: { reason: "no-target" } },
    },
  });
  // A sure none stays the classifier's answer.
  const sure = await elementEditHarness({
    files: STYLED_FILES,
    changes: ["color"],
    message: "make the card title red",
    picks: colored(
      {
        weights: [
          [/^None of these/u, 0.5],
          [CARD_TITLE("Orders"), 0.3],
          [CARD_TITLE("Invoices"), 0.2],
        ],
      },
      "red",
      "mid",
      "text",
    ),
  });
  expect((await sure.run()).next).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
      repair: { params: { reason: "no-target" } },
    },
  });
  expect(sure.mutate).not.toHaveBeenCalled();
});

test("a look-alike's text inside the picked element's own spelled text does not name it", async () => {
  // "Save" is inside "Save default": the request names the default button and not the other.
  const files = [
    {
      path: "src/app.tsx",
      source: STYLED_FILES[0]!.source.replace(
        '<Button class="bg-green-500 px-8">Publish</Button>',
        "<Button>Save default</Button>",
      ),
    },
  ];
  const DEFAULT = /JSX element <Button> [^\n]*\n?[^\n]*>Save default</u;
  const SAVE = /JSX element <Button> [^\n]*\n?[^\n]*>Save</u;
  const settled = await elementEditHarness({
    files,
    changes: ["color"],
    message: "make the Save default button red",
    picks: colored(DEFAULT, "red", "mid", "text"),
  });
  expect((await settled.run()).summary).toBe(
    'Changed "Save default" <Button> in App (src/app.tsx): text color: red, mid (class text-red-500)',
  );
  // The classifier's pick of the other button is not what the request names: the request spells "Save default" beside its "Save".
  const other = await elementEditHarness({
    files,
    changes: ["color"],
    message: "make the Save default button red",
    picks: colored(SAVE, "red", "mid", "text"),
  });
  expect(switchesOf(await other.run()).labels.slice(0, 2)).toEqual([
    '"Save default" <Button> in App (src/app.tsx)',
    '"Save" <Button> in App (src/app.tsx)',
  ]);
  expect(other.mutate).not.toHaveBeenCalled();
  // The plain button's request does not spell "Save default".
  const plain = await elementEditHarness({
    files,
    changes: ["color"],
    message: "make the Save button red",
    picks: colored(SAVE, "red", "mid", "text"),
  });
  expect((await plain.run()).summary).toBe(
    'Changed "Save" <Button> in App (src/app.tsx): text color: red, mid (class text-red-500)',
  );
  // A component's name holds no text: "save button" for SaveButton still spells the other button's "Save".
  const component = [
    {
      path: "src/app.tsx",
      source: `function SaveButton(props: { label: string }) {
  return <button>{props.label}</button>;
}
export function App() {
  return <main>
    <button>Save</button>
    <SaveButton label="Store" />
  </main>;
}
`,
    },
  ];
  const named = await elementEditHarness({
    files: component,
    changes: ["color"],
    message: "make the save button red",
    picks: colored(/<button> [^\n]*SaveButton/u, "red", "mid", "text"),
  });
  expect(switchesOf(await named.run()).labels).toHaveLength(3);
  expect(named.mutate).not.toHaveBeenCalled();
});

test("a request that names a table row by a text in it and a column by its header singles out the cell, or what the cell holds, from its look-alikes", async () => {
  const files = [
    {
      path: "src/app.tsx",
      source: `import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "karst/catalog";
export function App() {
  return <main>
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Order</TableHead>
          <TableHead>Total</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow>
          <TableCell>#1042</TableCell>
          <TableCell>$250.00</TableCell>
        </TableRow>
        <TableRow>
          <TableCell>#1043</TableCell>
          <TableCell>$75.00</TableCell>
        </TableRow>
      </TableBody>
    </Table>
    <table>
      <thead>
        <tr><th>Name</th><th>Role</th></tr>
      </thead>
      <tbody>
        <tr><td>Ada</td><td><span>Owner</span></td></tr>
        <tr><td>Ben</td><td><span>Editor</span></td></tr>
      </tbody>
    </table>
  </main>;
}
`,
    },
  ];
  const cell = (text: string) =>
    new RegExp(`JSX element <TableCell> [^\\n]*\\n?[^\\n]*>\\${text}<`, "u");
  const run = async (message: string, target: RegExp) => {
    const h = await elementEditHarness({
      files,
      changes: ["color"],
      message,
      picks: colored(target, "green", "mid", "text"),
    });
    return { outcome: await h.run(), mutate: h.mutate };
  };
  // "#1042" is a text of the row, "total" its column's header: no other cell is in both.
  const named = await run("make the total in the #1042 row green", cell("$250.00"));
  expect([named.outcome.next, named.outcome.summary.split(":")[0]]).toEqual([
    { kind: "done" },
    'Changed "$250.00" <TableCell> in App (src/app.tsx)',
  ]);
  // A pick in another row is not what the request names: the look-alike form, with the named cell.
  const other = await run("make the total in the #1042 row green", cell("$75.00"));
  expect(switchesOf(other.outcome).labels).toContain('"$250.00" <TableCell> in App (src/app.tsx)');
  expect(other.mutate).not.toHaveBeenCalled();
  // The column alone, or the row alone, names more than one cell.
  for (const message of ["make the total green", "make the #1042 cell green"]) {
    const open = await run(message, cell("$250.00"));
    expect(switchesOf(open.outcome).labels.length, message).toBeGreaterThan(2);
  }
  // A plain HTML table, and an element inside the cell: the span in Ada's row and the Role column.
  const span = await run(
    "make the role in the Ada row green",
    /JSX element <span> [^\n]*\n?[^\n]*>Owner</u,
  );
  expect([span.outcome.next, span.outcome.summary.split(":")[0]]).toEqual([
    { kind: "done" },
    'Changed "Owner" <span> in App (src/app.tsx)',
  ]);
});

test("a table row and column do not single out a cell whose columns may not line up with the header's, by a bare number, or by a nested table's header or texts", async () => {
  const app = (body: string) => [
    {
      path: "src/app.tsx",
      source: `export function App() {\n  return <main>\n${body}\n  </main>;\n}\n`,
    },
  ];
  const td = (text: string) =>
    new RegExp(`JSX element <td> [^\\n]*\\n?[^\\n]*>${text.replace("$", "\\$")}<`, "u");
  const run = async (body: string, message: string, target: RegExp) => {
    const h = await elementEditHarness({
      files: app(body),
      changes: ["color"],
      message,
      picks: colored(target, "green", "mid", "text"),
    });
    return { outcome: await h.run(), mutate: h.mutate };
  };
  const asks = (result: { outcome: ClassifierTurnOutcome; mutate: unknown }, why: string) => {
    expect(result.outcome.next, `${why}: ${result.outcome.summary}`).toEqual({ kind: "pending" });
    expect(result.mutate, why).not.toHaveBeenCalled();
  };
  // A spanning header cell: the header's second cell is not the body's second column.
  asks(
    await run(
      `<table>
      <thead><tr><th colSpan={2}>Customer</th><th>Total</th></tr></thead>
      <tbody>
        <tr><td>Ada</td><td>Lovelace</td><td>$250</td></tr>
        <tr><td>Ben</td><td>Ng</td><td>$75</td></tr>
      </tbody>
    </table>`,
      "make the total in the Ada row green",
      td("Lovelace"),
    ),
    "colSpan",
  );
  // "row 1" is a position, not the quantity cell's text "1".
  asks(
    await run(
      `<table>
      <thead><tr><th>Qty</th><th>Total</th></tr></thead>
      <tbody>
        <tr><td>2</td><td>$250</td></tr>
        <tr><td>1</td><td>$75</td></tr>
      </tbody>
    </table>`,
      "make the total in row 1 green",
      td("$75"),
    ),
    "a bare number",
  );
  // The nested table's header row is not the outer table's.
  asks(
    await run(
      `<table>
      <thead><tr><th>Name</th><th>Role</th></tr></thead>
      <tbody>
        <tr><td>Ada</td><td>Owner</td></tr>
        <tr><td>Ben</td><td><table><tbody>
          <tr><th>Due</th><th>Total</th></tr>
          <tr><td>$5</td><td>$6</td></tr>
        </tbody></table></td></tr>
      </tbody>
    </table>`,
      "make the total in the Ada row green",
      td("Owner"),
    ),
    "a nested header row",
  );
  // A nested table's text is not the outer row's: only the second row shows "Ada".
  const nested = await run(
    `<table>
      <thead><tr><th>Name</th><th>Total</th></tr></thead>
      <tbody>
        <tr><td><table><tbody><tr><td>Ada</td></tr></tbody></table></td><td>$250</td></tr>
        <tr><td>Ada</td><td>$75</td></tr>
      </tbody>
    </table>`,
    "make the total in the Ada row green",
    td("$75"),
  );
  expect([nested.outcome.next, nested.outcome.summary.split(":")[0]]).toEqual([
    { kind: "done" },
    'Changed "$75" <td> in App (src/app.tsx)',
  ]);
});

test("an element the request spells out is listed though the classifier answered it no, unless the answers already settle the targets", async () => {
  const RECENT = /The thing: the element "Recent" <h2> /u;
  const ORDERS_THING = /The thing: the element "Orders" <CardTitle> /u;
  // One yes and a count of two ask: the Invoices title, which the request names, is listed off; the Orders title is not listed.
  const asks = await severalHarness([[RECENT, 1]], "two", {
    files: STYLED_FILES,
    changes: ["size"],
    message: "make the Recent heading and the Invoices title bigger",
  });
  expect(switchesOf(await asks.run())).toMatchObject({
    labels: [
      '"Invoices" <CardTitle> in App (src/app.tsx)',
      '"Recent" <h2> in App (src/app.tsx)',
      "Something not listed",
    ],
    on: ['"Recent" <h2> in App (src/app.tsx)'],
  });
  // Two yes and a count of two are the targets: a named no adds no form.
  const settled = await severalHarness(
    [
      [RECENT, 1],
      [ORDERS_THING, 1],
    ],
    "two",
    {
      files: STYLED_FILES,
      changes: ["size"],
      message: "make the Recent heading and the Orders title bigger, not Invoices",
    },
  );
  const outcome = await settled.run();
  expect(outcome.pending?.form, outcome.summary).not.toMatchObject({ step: "targets" });
});

test("the element itself asked of an element with no size option asks the classifier once whether the request means its text; none ends unsupported", async () => {
  for (const [target, named, written, reason] of [
    [
      /JSX element <CardTitle> [^\n]*\n?[^\n]*>Orders</u,
      '"Orders" <CardTitle> in App (src/app.tsx)',
      "text-xl leading-none",
      "CardTitle has no size option",
    ],
    [
      /JSX element <h2> /u,
      '"Recent" <h2> in App (src/app.tsx)',
      "text-2xl",
      "it is a plain element with no size option; only its text size can be stepped",
    ],
  ] as const) {
    const picks = { "edit-target": target, ...sized("element") };
    // The request names the title, so its look-alike Invoices is not asked; the heading has none.
    const message = named.includes("<CardTitle>")
      ? "make the Orders title bigger"
      : "make it bigger";
    const h = await elementEditHarness({
      files: STYLED_FILES,
      changes: ["size"],
      message,
      picks: { ...picks, "edit-size-part": "text" },
    });
    const outcome = await h.run();
    expect([outcome.next, outcome.summary], named).toEqual([
      { kind: "done" },
      `Changed ${named}: text size: 1 step bigger (class ${written})`,
    ]);
    // One request about the element, between the round and the review.
    expect(h.sent().slice(3), named).toEqual([
      ["edit-size-part"],
      ["review1-leftover", "review1-next"],
    ]);
    expect(Object.keys(h.requests[3]!["edit-size-part"]!.criteria!), named).toEqual([
      "text",
      "none",
    ]);
    expect(h.states[3]!.element, named).toEqual(
      expect.stringContaining(named.includes("CardTitle") ? "<CardTitle>" : "<h2"),
    );
    // The host guesses neither way: "none of these" keeps the reason the element's own size cannot change.
    const none = await elementEditHarness({
      files: STYLED_FILES,
      changes: ["size"],
      message,
      picks,
    });
    expect((await none.run()).next, named).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
        repair: { params: { reason: "unsupported-target" } },
        message: expect.stringContaining(
          `the size change does not apply to the element ${named}: ${reason}; nothing was saved`,
        ),
      },
    });
    expect(none.mutate, named).not.toHaveBeenCalled();
  }
  // With no text size to step either, there is nothing to ask.
  const bare = await elementEditHarness({
    files: STYLED_FILES,
    changes: ["size"],
    message: "make it bigger",
    picks: { "edit-target": /JSX element <main> /u, ...sized("element") },
  });
  expect((await bare.run()).next).toMatchObject({
    kind: "refused",
    diagnostic: { repair: { params: { reason: "unsupported-target" } } },
  });
  expect(bare.sent().flat()).not.toContain("edit-size-part");
});

test("a card title made bigger and given a new text is one edit, after the user says which of two card titles", async () => {
  const h = await elementEditHarness({
    files: STYLED_FILES,
    changes: ["label", "size"],
    message: 'Make the card title bigger and make it say "Welcome home!"',
    picks: {
      "edit-target": {
        tie: [
          /JSX element <CardTitle> [^\n]*\n?[^\n]*>Orders</u,
          /JSX element <CardTitle> [^\n]*\n?[^\n]*>Invoices</u,
        ],
      },
      ...sized("text"),
    },
  });
  const asked = await h.run();
  expect(asked.pending).toMatchObject({
    form: { kind: "input", step: "targets" },
    state: { kind: "edit-targets" },
  });
  expect(switchesOf(asked).labels.slice(0, -1)).toEqual([
    '"Orders" <CardTitle> in App (src/app.tsx)',
    '"Invoices" <CardTitle> in App (src/app.tsx)',
  ]);
  const picked = await h.answer(asked, { value: { targets: [switchesOf(asked).keys[1]!] } });
  // The size steps from the class CardTitle applies itself; the text is the exact quoted phrase.
  expect([picked.next, picked.summary]).toEqual([
    { kind: "done" },
    'Changed "Invoices" <CardTitle> in App (src/app.tsx): text: "Welcome home!", text size: 1 step bigger (class text-xl leading-none)',
  ]);
  const title = h.handle("<CardTitle>", 1);
  // CardTitle's own line height is written after the size, which the component's class merge would otherwise drop it for.
  expect(h.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          property(title, "class", "text-xl leading-none"),
          { kind: "jsx.content.set", target: title, content: text("Welcome home!") },
        ],
      },
      undefined,
    ],
  ]);
});

test("the note about the text color is kept through the change-all question and an approval", async () => {
  // A Button under <For>: the pick replays the turn, and the saved summary carries the note.
  const repeated = await elementEditHarness({
    files: STYLED_FILES,
    changes: ["color"],
    message: "make the Open button red",
    picks: colored(/JSX element <Button> [^\n]*\n?[^\n]*>Open</u, "red", "mid"),
  });
  const scope = await repeated.run();
  expect(scope.pending!.state).toMatchObject({ kind: "element-scope" });
  expect(scope.pending!.question).toContain(
    "This change (background color: red, mid (class bg-red-500 hover:bg-red-500/85)) applies to every place it appears.",
  );
  const all = await repeated.answer(scope, { option: "all" });
  expect([all.next, all.summary]).toEqual([
    { kind: "done" },
    `Changed "Open" <Button> in App (src/app.tsx): background color: red, mid (class bg-red-500 hover:bg-red-500/85). ${TEXT_NOTE}`,
  ]);
  expect(repeated.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          property(repeated.handle("<Button>", 1), "class", "bg-red-500 hover:bg-red-500/85"),
        ],
        scope: "all",
      },
      undefined,
    ],
  ]);

  // An approval answers on the stored edit alone: the question's state holds the note.
  const gated = await elementEditHarness({
    files: STYLED_FILES,
    changes: ["color"],
    message: "make the Save button red",
    picks: colored(SAVE, "red", "mid"),
    result: (request) =>
      request.confirmation !== undefined
        ? undefined
        : {
            status: "confirmation-required",
            savedBasis: undefined,
            confirmation: { ...ELEMENT_CONFIRMATION, operationId: "ti1_b3:element" } as never,
          },
  });
  const asked = await gated.run();
  expect(asked.pending!.state).toMatchObject({
    kind: "element-approval",
    note: TEXT_NOTE,
    interpretations: [
      'change "Save" <Button> in App (src/app.tsx)',
      "  background color: red, mid (class bg-red-500 hover:bg-red-500/85)",
      `  note: ${TEXT_NOTE}`,
    ],
  });
  const approved = await gated.answer(asked, { confirm: true });
  expect([approved.next, approved.summary]).toEqual([
    { kind: "done" },
    `Saved after approval. ${TEXT_NOTE}`,
  ]);
});

test("a color the element already has writes nothing and says so; with a change beside it the edit is made and the line still says it", async () => {
  const same = await elementEditHarness({
    files: STYLED_FILES,
    changes: ["color"],
    message: "make the Publish button green",
    picks: colored(PUBLISH, "green", "same"),
  });
  const outcome = await same.run();
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    "The element already has that value; nothing was changed",
  ]);
  expect((outcome.trace as { interpretations: string[] }).interpretations).toEqual([
    'change "Publish" <Button> in App (src/app.tsx)',
    "  background color: green, as light or dark as now (it already has bg-green-500)",
  ]);
  // The review still ran; the host was never asked to make an edit of no operations.
  expect(same.sent().at(-1)).toEqual(["review1-leftover", "review1-next"]);
  expect(same.mutate).not.toHaveBeenCalled();

  const beside = await elementEditHarness({
    files: STYLED_FILES,
    changes: ["color", "size"],
    message: "make the Publish button green and its text bigger",
    picks: { ...colored(PUBLISH, "green", "same"), ...sized("text") },
  });
  const made = await beside.run();
  expect([made.next, made.summary]).toEqual([
    { kind: "done" },
    'Changed "Publish" <Button> in App (src/app.tsx): ' +
      "background color: green, as light or dark as now (it already has bg-green-500), text size: 1 step bigger (class text-lg)",
  ]);
  expect(beside.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [property(beside.handle("<Button", 1), "class", "bg-green-500 px-8 text-lg")],
      },
      undefined,
    ],
  ]);
});

// Hide and show, and literal settings on a use.
const PROP_FILES = [
  {
    path: "src/app.tsx",
    source: `import { For } from "solid-js";
import { Button, Checkbox, DialogContent, TextFieldInput } from "karst/catalog";
import { Panel } from "./parts";
const rows = [1];
const extra = {};
const many = true;
export function App() {
  return <main>
    <section class="flex gap-2">Debug</section>
    <p hidden>Secret</p>
    <div class="hidden md:flex">Toolbar</div>
    <Button class="px-8">Export</Button>
    <Button class="hidden">Restore</Button>
    <Button size="sm" disabled={false}>Send</Button>
    <input type="number" min={1} />
    <textarea rows={9} {...extra} disabled="disabled"></textarea>
    <TextFieldInput type="text" />
    <Panel rows={10} compact={false} title="Totals">Totals</Panel>
    <Panel rows={4} title="Rows">Rows</Panel>
    <Panel title="Plain">Plain</Panel>
    <select disabled multiple={many}>Pick</select>
    <Checkbox>Newsletter</Checkbox>
    <Checkbox checked={false}>Terms</Checkbox>
    <DialogContent>Details</DialogContent>
    <For each={rows}>{() => <span>Row</span>}</For>
  </main>;
}
`,
  },
  {
    path: "src/parts.tsx",
    source: `export function Panel(props: { rows?: number; compact?: boolean; title: string }) { return <div>{props.title}</div>; }
`,
  },
];
const valueAt = (opening: string, more = "") =>
  new RegExp(`JSX element ${opening} [^\\n]*\\n?[^\\n]*${more}`, "u");
const visibilityHarness = (
  way: "hide" | "show",
  target: RegExp,
  more: Parameters<typeof elementEditHarness>[0] = {},
) =>
  elementEditHarness({
    files: PROP_FILES,
    changes: ["visibility"],
    message: `${way} it`,
    ...more,
    picks: { "edit-target": target, "edit-visibility-way": way, ...more.picks },
  });
const settingHarness = (
  target: RegExp,
  value: RegExp | string,
  more: Parameters<typeof elementEditHarness>[0] = {},
) =>
  elementEditHarness({
    files: PROP_FILES,
    changes: ["prop"],
    message: "set it to 5",
    ...more,
    picks: {
      "edit-target": target,
      "edit-prop-number": "n0",
      "edit-prop-value": value,
      ...more.picks,
    },
  });

test("hide writes the hidden attribute on an HTML element and class hidden on a catalog component; show removes them", async () => {
  const section = await visibilityHarness("hide", valueAt("<section>"));
  const outcome = await section.run();
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    'Changed "Debug" <section> in App (src/app.tsx): hide (hidden attribute)',
  ]);
  // The round asks hide or show as one change, closed by none of these.
  expect(Object.keys(section.requests[2]!["edit-visibility-way"]!.criteria!)).toEqual([
    "hide",
    "show",
    "none",
  ]);
  const flag = {
    operations: [
      {
        kind: "jsx.property.set",
        target: section.handle("<section"),
        name: "hidden",
        valueExpression: "true",
      },
    ],
  };
  expect(section.checks).toEqual([flag]);
  expect(section.edits()).toEqual([["nf-edit", flag, undefined]]);

  const button = await visibilityHarness("hide", valueAt("<Button>", ">Export<"), {
    message: "hide the Export button",
  });
  expect((await button.run()).summary).toBe(
    'Changed "Export" <Button> in App (src/app.tsx): hide (class hidden)',
  );
  expect(button.edits()).toEqual([
    [
      "nf-edit",
      { operations: [property(button.handle("<Button"), "class", "px-8 hidden")] },
      undefined,
    ],
  ]);

  const paragraph = await visibilityHarness("show", valueAt("<p>"));
  expect((await paragraph.run()).summary).toBe(
    'Changed "Secret" <p> in App (src/app.tsx): show (removes the hidden attribute)',
  );
  expect(paragraph.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          { kind: "jsx.property.remove", target: paragraph.handle("<p"), name: "hidden" },
        ],
      },
      undefined,
    ],
  ]);

  const restore = await visibilityHarness("show", valueAt("<Button>", ">Restore<"), {
    message: "show the Restore button",
  });
  expect((await restore.run()).summary).toBe(
    'Changed "Restore" <Button> in App (src/app.tsx): show (removes class hidden)',
  );
  expect(restore.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          { kind: "jsx.property.remove", target: restore.handle("<Button", 1), name: "class" },
        ],
      },
      undefined,
    ],
  ]);
});

test("hide and show refuse what they cannot read, never claim an element shown, say an element already hidden, and ask all for a repeated one", async () => {
  for (const [way, target, words, detail] of [
    [
      "hide",
      valueAt("<div>", "Toolbar"),
      "Toolbar",
      'hiding or showing does not apply to the element "Toolbar" <div> in App (src/app.tsx): ' +
        "its class md:flex sets how it displays under md, so whether it shows there cannot be read from its source",
    ],
    [
      "show",
      valueAt("<section>"),
      "Debug section",
      "nothing written in its source hides it (no hidden attribute or hidden class), so the classifier cannot tell what hides it",
    ],
    [
      "hide",
      valueAt("<Panel>", "Totals"),
      "Totals panel",
      "it is the project's own component Panel; the classifier hides and shows only an HTML element",
    ],
    [
      "hide",
      valueAt("<DialogContent>"),
      "dialog details",
      "DialogContent renders more than the part its class reaches, such as a backdrop or a wrapper, " +
        "so a hidden class would hide only part of it",
    ],
  ] as const) {
    for (const route of ["classifier-only", "classifier-then-agent"] as const) {
      const h = await visibilityHarness(way, target, { message: `${way} the ${words}` });
      const outcome = await h.run({ route });
      if (route === "classifier-only")
        expect(outcome.next, detail).toMatchObject(leaves("unsupported-target", detail));
      else
        expect(outcome.next, detail).toMatchObject({
          kind: "handoff",
          prompt: expect.stringContaining(detail),
        });
      expect([h.checks, h.mutate.mock.calls]).toEqual([[], []]);
    }
  }
  const already = await visibilityHarness("hide", valueAt("<p>"));
  const outcome = await already.run();
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    "The element already has that value; nothing was changed",
  ]);
  expect(traceOf(outcome).interpretations).toEqual([
    'change "Secret" <p> in App (src/app.tsx)',
    "  hide (it is already hidden)",
  ]);
  expect(already.mutate).not.toHaveBeenCalled();
  // A loop's item renders once per item: as for a color, every place changes on the user's answer.
  const looped = await visibilityHarness("hide", valueAt("<span>"));
  const asked = await looped.run();
  expect(asked.pending!.question).toContain(
    "This change (hide (hidden attribute)) applies to every place it appears. Change all, or leave it?",
  );
  expect((await looped.answer(asked, { option: "all" })).next).toEqual({ kind: "done" });
  expect(looped.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          {
            kind: "jsx.property.set",
            target: looped.handle("<span"),
            name: "hidden",
            valueExpression: "true",
          },
        ],
        scope: "all",
      },
      undefined,
    ],
  ]);
  // Removing is structural: beside hiding, neither is made.
  const both = await visibilityHarness("hide", valueAt("<section>"), {
    changes: ["visibility", "remove"],
  });
  expect((await both.run()).next).toMatchObject(
    leaves(
      "unsupported-target",
      "the request asks to remove the element and also for hiding or showing; a removed element cannot be changed as well; nothing was saved",
    ),
  );
  // Beside a color, hide builds on the class the color writes.
  const withColor = await visibilityHarness("hide", valueAt("<Button>", ">Export<"), {
    changes: ["color", "visibility"],
    message: "make the Export button red and hide it",
    picks: colored(/JSX element <Button> [^\n]*\n?[^\n]*>Export</u, "red", "mid"),
  });
  expect((await withColor.run()).summary).toBe(
    'Changed "Export" <Button> in App (src/app.tsx): background color: red, mid (class bg-red-500 hover:bg-red-500/85), hide (class hidden). ' +
      TEXT_NOTE,
  );
  expect(withColor.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          property(
            withColor.handle("<Button"),
            "class",
            "px-8 bg-red-500 hover:bg-red-500/85 hidden",
          ),
        ],
      },
      undefined,
    ],
  ]);
});

test("a setting is one Choice of the element's settings with their values: a number from the request, true or false, or each listed value", async () => {
  const minimum = await settingHarness(valueAt("<input>", "min="), /^min = 5/u);
  const outcome = await minimum.run();
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    "Changed <input> in App (src/app.tsx): min: 5",
  ]);
  // The request's number is asked in the round; the setting and its value with the element in view,
  // then whether it sets another.
  expect(minimum.sent().slice(2)).toEqual([
    [...EDIT_ROUND_IDS.slice(0, 4), "edit-prop-number", ...EDIT_ROUND_IDS.slice(4)],
    ["edit-prop-value"],
    ["edit-prop-value-2"],
    ["review1-leftover", "review1-next"],
  ]);
  expect(minimum.requests[2]!["edit-prop-number"]!.criteria).toMatchObject({ n0: "5" });
  // An input's boolean attributes from the table, then its literal props; hidden is hide's.
  expect(Object.values(minimum.requests[3]!["edit-prop-value"]!.criteria!)).toEqual([
    ...["disabled", "required", "readonly", "checked", "multiple", "autofocus"].flatMap((name) => [
      `${name} = true (now not set)`,
      `${name} = false (now not set)`,
    ]),
    "min = 5 (now 1)",
    "None of these: the setting or the value the request asks for is not listed",
  ]);
  expect(minimum.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          {
            kind: "jsx.property.set",
            target: minimum.handle("<input"),
            name: "min",
            valueExpression: "5",
          },
        ],
      },
      undefined,
    ],
  ]);

  const disabled = await settingHarness(valueAt("<input>", "min="), /^disabled = true/u, {
    message: "disable the number input",
  });
  expect((await disabled.run()).summary).toBe(
    "Changed <input> in App (src/app.tsx): disabled: true",
  );
  expect(disabled.sent()[2]).not.toContain("edit-prop-number");
  expect(Object.values(disabled.requests[3]!["edit-prop-value"]!.criteria!)).not.toContain(
    "min = 5 (now 1)",
  );
  expect(disabled.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          {
            kind: "jsx.property.set",
            target: disabled.handle("<input"),
            name: "disabled",
            valueExpression: "true",
          },
        ],
      },
      undefined,
    ],
  ]);

  // A catalog component's props of a known kind, variants included; a type of hidden is never offered.
  const outline = await settingHarness(valueAt("<Button>", ">Export<"), /^variant = "outline"/u, {
    message: "make the Export button outline",
  });
  expect((await outline.run()).summary).toBe(
    'Changed "Export" <Button> in App (src/app.tsx): variant: "outline"',
  );
  expect(Object.values(outline.requests[3]!["edit-prop-value"]!.criteria!)).toEqual(
    expect.arrayContaining([
      "disabled = true (now not set)",
      'size = "lg" (now not set)',
      'variant = "outline" (now not set)',
    ]),
  );
  expect(outline.edits()).toEqual([
    [
      "nf-edit",
      { operations: [property(outline.handle("<Button"), "variant", "outline")] },
      undefined,
    ],
  ]);
  const field = await settingHarness(valueAt("<TextFieldInput>"), /^type = "email"/u, {
    message: "make it an email field",
  });
  expect((await field.run()).next).toEqual({ kind: "done" });
  const types = Object.values(field.requests[3]!["edit-prop-value"]!.criteria!).filter(
    (criterion) => criterion.startsWith("type = "),
  );
  expect(types).toContain('type = "email" (now "text")');
  expect(types.some((criterion) => criterion.startsWith('type = "hidden"'))).toBe(false);

  // A project component offers its literal props only.
  const panel = await settingHarness(valueAt("<Panel>", "Totals"), /^rows = 5/u, {
    message: "set the Totals panel to 5",
  });
  expect((await panel.run()).summary).toBe(
    'Changed "Totals" <Panel> in App (src/app.tsx): rows: 5',
  );
  expect(Object.values(panel.requests[3]!["edit-prop-value"]!.criteria!)).toEqual([
    "rows = 5 (now 10)",
    "compact = true (now false)",
    "compact = false (now false)",
    "None of these: the setting or the value the request asks for is not listed",
  ]);
});

test("a setting refuses a spread after it, a kind other than the one written, and a value it cannot list; a value it already has writes nothing", async () => {
  for (const [target, value, message, detail] of [
    [
      valueAt("<textarea>"),
      /^rows = 5/u,
      "set its rows to 5",
      "a spread after its rows may supply another value",
    ],
    [
      valueAt("<textarea>"),
      /^disabled = true/u,
      "disable the text area",
      "its disabled is written as a text, and the classifier writes disabled only as true or false, the kind it takes",
    ],
    [
      valueAt("<Panel>", "Totals"),
      "none",
      "set the Totals panel to 5",
      "the setting or the value the request asks for is not one classifier can set on the element",
    ],
    [
      valueAt("<Panel>", "Rows"),
      "none",
      "make the Rows panel bigger",
      "the request states no number for its settings",
    ],
    [
      valueAt("<Panel>", "Plain"),
      "none",
      "set the Plain panel to 5",
      "it has no number, on or off, or listed-option setting the classifier can set",
    ],
  ] as const) {
    const h = await settingHarness(target, value, { message });
    expect((await h.run()).next, detail).toMatchObject(
      leaves("unsupported-target", `: ${detail}; nothing was saved`),
    );
    expect([h.checks, h.mutate.mock.calls]).toEqual([[], []]);
  }
  const same = await settingHarness(valueAt("<Button>", ">Send<"), /^disabled = false/u, {
    message: "enable the Send button",
  });
  const outcome = await same.run();
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    "The element already has that value; nothing was changed",
  ]);
  expect(traceOf(outcome).interpretations).toEqual([
    'change "Send" <Button> in App (src/app.tsx)',
    "  disabled: false (it already has it)",
  ]);
});

test("a controlled prop is offered only where the use writes it, else its default; false on an HTML attribute removes it; a computed prop is refused by name", async () => {
  // Checkbox's checked without a handler would keep it from changing: its default is offered instead.
  const newsletter = await settingHarness(
    valueAt("<Checkbox>", "Newsletter"),
    /^defaultChecked = true/u,
    { message: "tick the Newsletter checkbox" },
  );
  expect((await newsletter.run()).summary).toBe(
    'Changed "Newsletter" <Checkbox> in App (src/app.tsx): defaultChecked: true',
  );
  const offered = Object.values(newsletter.requests[3]!["edit-prop-value"]!.criteria!);
  expect(offered).toContain("defaultChecked = true (now not set)");
  expect(offered.some((criterion) => criterion.startsWith("checked = "))).toBe(false);
  expect(newsletter.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          {
            kind: "jsx.property.set",
            target: newsletter.handle("<Checkbox"),
            name: "defaultChecked",
            valueExpression: "true",
          },
        ],
      },
      undefined,
    ],
  ]);
  const terms = await settingHarness(valueAt("<Checkbox>", "Terms"), /^checked = true/u, {
    message: "tick the Terms checkbox",
  });
  expect((await terms.run()).next).toEqual({ kind: "done" });
  const kept = Object.values(terms.requests[3]!["edit-prop-value"]!.criteria!);
  expect(kept).toContain("checked = true (now false)");
  expect(kept.some((criterion) => criterion.startsWith("defaultChecked = "))).toBe(false);

  // An HTML boolean attribute is off when absent: false removes it, and an absent one already is.
  const select = await settingHarness(valueAt("<select>"), /^disabled = false/u, {
    message: "enable the select",
  });
  expect((await select.run()).summary).toBe(
    'Changed "Pick" <select> in App (src/app.tsx): disabled: false',
  );
  expect(select.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          { kind: "jsx.property.remove", target: select.handle("<select"), name: "disabled" },
        ],
      },
      undefined,
    ],
  ]);
  const absent = await settingHarness(valueAt("<input>", "min="), /^required = false/u, {
    message: "make the number input optional",
  });
  const outcome = await absent.run();
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    "The element already has that value; nothing was changed",
  ]);
  expect(traceOf(outcome).interpretations).toEqual([
    "change <input> in App (src/app.tsx)",
    "  required: false (it already has it)",
  ]);
  expect(absent.mutate).not.toHaveBeenCalled();
  const computed = await settingHarness(valueAt("<select>"), /^multiple = false/u, {
    message: "let the select take one choice",
  });
  expect((await computed.run()).next).toMatchObject(
    leaves(
      "unsupported-target",
      ": its multiple is computed, so the classifier does not replace it with a fixed value; nothing was saved",
    ),
  );
  expect(computed.mutate).not.toHaveBeenCalled();
});

test("a size prop stays offered beside a size change; picked there, it repeats the change unless the request names its value", async () => {
  const send = valueAt("<Button>", ">Send<");
  // "large" or "lg" asks for lg itself: the setting folds first, and the step bigger from lg
  // refuses rather than saving another size.
  for (const message of ["make the Send button large", "make the Send button bigger, size lg"]) {
    const named = await settingHarness(send, /^size = "lg"/u, {
      changes: ["size", "prop"],
      message,
      picks: sized("element"),
    });
    expect((await named.run()).next, message).toMatchObject(
      leaves(
        "unsupported-target",
        'the size change does not apply to the element "Send" <Button> in App (src/app.tsx): its size "lg" is already the largest size of Button; nothing was saved',
      ),
    );
    expect(named.mutate, message).not.toHaveBeenCalled();
  }
  for (const pick of [/^size = "default"/u, /^size = "lg"/u]) {
    const harness = await settingHarness(send, pick, {
      changes: ["size", "prop"],
      message: "make the Send button bigger",
      picks: sized("element"),
    });
    expect((await harness.run()).summary).toBe(
      'Changed "Send" <Button> in App (src/app.tsx): element size: 1 step bigger (size="default")',
    );
    expect(harness.edits()).toEqual([
      [
        "nf-edit",
        { operations: [property(harness.handle("<Button", 2), "size", "default")] },
        undefined,
      ],
    ]);
  }
});

// Structural edits and check mode: remove is the structural capability these cases drive; its own
// shapes are under "Remove and move" below. The catalog's check is scripted.
const REMOVE_FILES = [
  {
    path: "src/app.tsx",
    source: `import { For } from "solid-js";
const rows = [1];
export function App() {
  return <main>
    <p>Hello <b>big</b> world</p>
    <button title="Save project">Save</button>
    <For each={rows}>{() => <li><em>Item</em></li>}</For>
  </main>;
}
`,
  },
];
const REMOVED_LINE = "  remove the element and everything written inside it";
// Hiding and moving are named beside it so a request to hide or move an element is not read as removing it.
const REMOVE_CRITERION =
  "Remove an existing element from the code, with everything written inside it (hiding it keeps it in the code; moving it keeps it elsewhere)";
const checked = (
  more: Partial<Extract<SourceEditCheckV1, { readonly kind: "checked" }>> = {},
): SourceEditCheckV1 => ({
  kind: "checked",
  changed: true,
  modules: [],
  unreferenced: [],
  ...more,
});

test("a removal is the element's one structural change: the classifier's built requests name it, the check runs before the review, and one jsx.remove saves", async () => {
  let sentBeforeCheck = -1;
  const h = await elementEditHarness({
    changes: ["remove"],
    message: "remove the save button",
    picks: { "edit-target": /JSX element <button> /u },
    check: () => {
      sentBeforeCheck = h.requests.length;
      return checked();
    },
  });
  const outcome = await h.run();
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    `Changed ${BUTTON_LABEL}: removed`,
  ]);
  // The request kind and the edit round name removing; the round's changes list it for the leftover check.
  expect(h.requests[0]!.q1!.criteria!.edit).toBe(REQUEST_KINDS.edit);
  expect(REQUEST_KINDS.edit).toContain("removes, moves or hides an existing element");
  expect(h.sent()[2]).toEqual(EDIT_ROUND_IDS);
  expect(h.states[2]!.changes).toContain(REMOVE_CRITERION);
  // The check ran after the edit round and before the review, which reads the removal as built.
  expect(sentBeforeCheck).toBe(3);
  expect(h.sent()[3]).toEqual(["review1-leftover", "review1-next"]);
  expect(h.states[3]).toMatchObject({
    built: [`change ${BUTTON_LABEL}`, REMOVED_LINE],
    review_round: 1,
  });
  const removal = { operations: [{ kind: "jsx.remove", target: h.handle("<button") }] };
  expect(h.checks).toEqual([removal]);
  expect(h.edits()).toEqual([["nf-edit", removal, undefined]]);
});

test("a structural change beside another change of the same element is unsupported before the element is read, checked or reviewed", async () => {
  for (const route of ["classifier-only", "classifier-then-agent"] as const) {
    const h = await elementEditHarness({
      changes: ["label", "remove"],
      picks: { "edit-target": /JSX element <button> /u },
    });
    const outcome = await h.run({ route });
    const detail =
      "the request asks to remove the element and also for the text change; a removed element cannot be changed as well; nothing was saved";
    if (route === "classifier-only")
      expect(outcome.next).toMatchObject(leaves("unsupported-target", detail));
    else
      expect(outcome.next).toMatchObject({
        kind: "handoff",
        prompt: expect.stringContaining(detail),
      });
    expect(h.sent().flat()).not.toContain("review1-leftover");
    expect([h.checks, h.mutate.mock.calls]).toEqual([[], []]);
  }
});

test("a removal of what holds no JSX place, or of a loop's item, is unsupported before the check; inside an item it asks all, checked with scope all", async () => {
  for (const [opening, detail] of [
    [
      "<main>",
      "it is not directly among an element's children: it is what a component returns, " +
        "or it sits inside an expression (a condition, a branch, a callback's result or an attribute's value), so removing it changes that code",
    ],
    [
      "<li>",
      "it is what a list renders for each of its items; removing one is a change to the list's data",
    ],
  ] as const) {
    const h = await elementEditHarness({
      files: REMOVE_FILES,
      changes: ["remove"],
      picks: { "edit-target": new RegExp(`JSX element ${opening} `, "u") },
    });
    expect((await h.run()).next, opening).toMatchObject(
      leaves("unsupported-target", `: ${detail}; nothing was saved`),
    );
    expect([h.checks, h.mutate.mock.calls], opening).toEqual([[], []]);
  }
  const h = await elementEditHarness({
    files: REMOVE_FILES,
    changes: ["remove"],
    picks: { "edit-target": /JSX element <em> /u },
  });
  const asked = await h.run();
  expect(asked.pending!.question).toBe(
    'The element "Item" <em> in App (src/app.tsx) appears in more than one place. ' +
      "This change (remove the element and everything written inside it) applies to every place it appears. Change all, or leave it?",
  );
  const all = await h.answer(asked, { option: "all" });
  expect([all.next, all.summary]).toEqual([
    { kind: "done" },
    'Changed "Item" <em> in App (src/app.tsx): removed',
  ]);
  const removal = { operations: [{ kind: "jsx.remove", target: h.handle("<em") }], scope: "all" };
  // The check before the question already carried the scope the save sends.
  expect(h.checks).toEqual([removal, removal]);
  expect(h.edits()).toEqual([["nf-edit", removal, undefined]]);
});

test("check mode decides before the review: a refusal it foresees leaves the classifier, any other is kept, and declarations left unread are said", async () => {
  const picks = { "edit-target": /JSX element <b> /u };
  const refusal = (
    code: string,
    message: string,
  ): Extract<SourceEditCheckV1, { readonly kind: "refused" }> => ({
    kind: "refused",
    diagnostics: [
      {
        code,
        fault: "user",
        message,
        repair: { id: "fix-nf-operation", params: { reason: "joined-text" } },
      },
    ] as never,
  });
  for (const route of ["classifier-only", "classifier-then-agent"] as const) {
    const h = await elementEditHarness({
      files: REMOVE_FILES,
      changes: ["remove"],
      picks,
      check: () =>
        refusal(
          "KST_SOURCE_OPERATION_INAPPLICABLE",
          "KST_SOURCE_OPERATION_INAPPLICABLE: the removal joins two texts",
        ),
    });
    const outcome = await h.run({ route });
    // The typed reason is said in plain words, not by the host's message.
    const detail =
      'the host cannot make this change to the element "big" <b> in App (src/app.tsx): taking it out would join the text around it into one; nothing was saved';
    if (route === "classifier-only")
      expect(outcome.next).toMatchObject(leaves("unsupported-target", detail));
    else
      expect(outcome.next).toMatchObject({
        kind: "handoff",
        prompt: expect.stringContaining(detail),
      });
    expect(h.sent().flat()).not.toContain("review1-leftover");
    expect(h.mutate).not.toHaveBeenCalled();
  }
  // A moved basis is the turn's, as at a save; any other refusal answers what the controller built.
  const stale = refusal(
    "KST_SOURCE_TARGET_STALE",
    "KST_SOURCE_TARGET_STALE: the project basis moved",
  );
  const kept = await elementEditHarness({
    files: REMOVE_FILES,
    changes: ["remove"],
    picks,
    check: () => stale,
  });
  expect((await kept.run({ route: "classifier-then-agent" })).next).toEqual({
    kind: "refused",
    diagnostic: stale.diagnostics[0],
  });
  expect(kept.mutate).not.toHaveBeenCalled();
  const shape = await elementEditHarness({
    files: REMOVE_FILES,
    changes: ["remove"],
    picks,
    check: () =>
      refusal("KST_SOURCE_REQUEST_INVALID", "KST_SOURCE_REQUEST_INVALID: nfEdit is malformed"),
  });
  expect((await shape.run({ route: "classifier-then-agent" })).next).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_CONTROLLER_FAILED",
      fault: "system",
      message: expect.stringContaining(
        "KST_SOURCE_REQUEST_INVALID: KST_SOURCE_REQUEST_INVALID: nfEdit is malformed",
      ),
    },
  });
  expect(shape.mutate).not.toHaveBeenCalled();
  // Declarations the edit leaves unread stay in the source, and the review and the result say so.
  const unread = await elementEditHarness({
    files: REMOVE_FILES,
    changes: ["remove"],
    picks,
    check: () =>
      checked({
        unreferenced: [
          { path: "src/app.tsx", component: "App", names: ["label"] },
          { path: "src/app.tsx", names: ["rows", "more"] },
        ],
      }),
  });
  const outcome = await unread.run();
  const note =
    "After this change nothing reads label in App (src/app.tsx), or rows and more in src/app.tsx; they stay in the source.";
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    `Changed "big" <b> in App (src/app.tsx): removed. ${note}`,
  ]);
  expect(unread.states.at(-1)).toMatchObject({
    built: ['change "big" <b> in App (src/app.tsx)', REMOVED_LINE, `  note: ${note}`],
  });
});

test("a target inside one the request removes leaves the classifier before the review: their changes cannot be made together", async () => {
  const P = /The thing: the element "Hello big world" <p> /u;
  const B = /The thing: the element "big" <b> /u;
  // The paragraph holds the bold text, so the user says which things change; the answer's order is not the rule's.
  for (const inner of [false, true]) {
    const h = await elementEditHarness({
      files: REMOVE_FILES,
      message: 'remove the greeting and make "big" say "Go"',
      nouls: { "edit-several": 1 },
      said: [
        [P, 1],
        [B, 1],
      ],
      picks: { "edit-count": "two" },
      about: [
        { thing: P, changes: { remove: 1 } },
        { thing: B, changes: { label: 1 }, picks: { "edit-label-text": /"Go"/u } },
      ],
    });
    const asked = await h.run();
    const both = switchesOf(asked).keys.filter((key) => key !== "not-listed");
    expect(both).toHaveLength(2);
    const outcome = await h.answer(asked, {
      value: { targets: inner ? [...both].reverse() : both },
    });
    expect(outcome.next).toMatchObject(
      leaves(
        "several-targets",
        '"big" <b> in App (src/app.tsx) is inside "Hello big world" <p> in App (src/app.tsx), which the request removes, so the two changes cannot be made together; nothing was saved',
      ),
    );
    expect(h.sent().flat()).not.toContain("review1-leftover");
    expect([h.checks, h.mutate.mock.calls]).toEqual([[], []]);
  }
});

// A set's element edits, checked together: <b> and <i> each leave a text on one side, and both
// together join "Hello " and " world". <em> and <span> render once per row.
const SET_FILES = [
  {
    path: "src/app.tsx",
    source: `import { For } from "solid-js";
const rows = [1];
export function App() {
  return <main>
    <p>Hello <b>bold</b><i>slanted</i> world</p>
    <For each={rows}>{() => <li><em>Item</em><span>Tag</span></li>}</For>
  </main>;
}
`,
  },
];
const BOLD = /The thing: the element "bold" <b> /u;
const SLANTED = /The thing: the element "slanted" <i> /u;
const ITEM = /The thing: the element "Item" <em> /u;
const removing = (...things: RegExp[]) => ({
  files: SET_FILES,
  message: "remove them",
  nouls: { "edit-several": 1 },
  said: things.map((thing) => [thing, 1] as const),
  picks: { "edit-count": "two" },
  about: things.map((thing) => ({ thing, changes: { remove: 1 } })),
});

test("a set's element edits are checked together before the review, as the save submits them: a refusal one edit causes another is said of its target", async () => {
  for (const route of ["classifier-only", "classifier-then-agent"] as const) {
    const h = await elementEditHarness({
      ...removing(BOLD, SLANTED),
      check: (edit) =>
        "batch" in edit
          ? {
              kind: "refused",
              entries: [1],
              diagnostics: [
                {
                  code: "KST_SOURCE_OPERATION_INAPPLICABLE",
                  fault: "user",
                  message:
                    "KST_SOURCE_OPERATION_INAPPLICABLE: taking the element out would join the text around it",
                  repair: { id: "fix-source-operation", params: { reason: "joined-text" } },
                },
              ] as never,
            }
          : checked(),
    });
    const outcome = await h.run({ route });
    const detail =
      'the host cannot make this change to the element "slanted" <i> in App (src/app.tsx): taking it out would join the text around it into one; nothing was saved';
    if (route === "classifier-only")
      expect(outcome.next).toMatchObject(leaves("unsupported-target", detail));
    else
      expect(outcome.next).toMatchObject({
        kind: "handoff",
        prompt: expect.stringContaining(detail),
      });
    // One check of the set, none of each element alone.
    expect(h.checks).toEqual([
      {
        batch: [
          {
            kind: "nf-edit",
            nfEdit: { operations: [{ kind: "jsx.remove", target: h.handle("<b") }] },
          },
          {
            kind: "nf-edit",
            nfEdit: { operations: [{ kind: "jsx.remove", target: h.handle("<i") }] },
          },
        ],
      },
    ]);
    expect(h.sent().flat()).not.toContain("review1-leftover");
    expect(h.mutate).not.toHaveBeenCalled();
  }
  // A refusal of both entries names both, and its words speak of them.
  const together = await elementEditHarness({
    ...removing(BOLD, SLANTED),
    check: (edit) =>
      "batch" in edit
        ? {
            kind: "refused",
            entries: [0, 1],
            diagnostics: [
              {
                code: "KST_SOURCE_OPERATION_INAPPLICABLE",
                fault: "user",
                message: "KST_SOURCE_OPERATION_INAPPLICABLE: joined",
                repair: { id: "fix-source-operation", params: { reason: "joined-text" } },
              },
            ] as never,
          }
        : checked(),
  });
  expect((await together.run()).next).toMatchObject(
    leaves(
      "unsupported-target",
      'the host cannot make this change to the elements "bold" <b> in App (src/app.tsx) and ' +
        '"slanted" <i> in App (src/app.tsx): taking them out would join the text around them into one; nothing was saved',
    ),
  );
  // Two entries that change one object leave the classifier as at the save.
  const collide = await elementEditHarness({
    ...removing(BOLD, SLANTED),
    check: (edit) =>
      "batch" in edit
        ? {
            kind: "refused",
            entries: [0, 1],
            diagnostics: [
              {
                code: "KST_BATCH_CONFLICT",
                fault: "user",
                message: "KST_BATCH_CONFLICT",
                repair: {
                  id: "fix-batch-conflict",
                  params: { reason: "element-replaced", entries: [0, 1] },
                },
              },
            ] as never,
          }
        : checked(),
  });
  expect((await collide.run()).next).toMatchObject(
    leaves(
      "several-targets",
      'the changes of "bold" <b> in App (src/app.tsx) and "slanted" <i> in App (src/app.tsx) cannot be made as one change (element-replaced); nothing was saved',
    ),
  );
  expect(collide.mutate).not.toHaveBeenCalled();
});

test("a set's check gives each element edit the scope it runs with: every place for one that repeats, none for one that renders once; the set's unread note is said once", async () => {
  const h = await elementEditHarness({
    ...removing(BOLD, ITEM),
    check: () => checked({ unreferenced: [{ path: "src/app.tsx", names: ["rows"] }] }),
  });
  const asked = await h.run();
  const bold = {
    kind: "nf-edit",
    nfEdit: { operations: [{ kind: "jsx.remove", target: h.handle("<b") }] },
  };
  const item = { operations: [{ kind: "jsx.remove", target: h.handle("<em") }] };
  expect(h.checks).toEqual([
    { batch: [bold, { kind: "nf-edit", nfEdit: { ...item, scope: "all" } }] },
  ]);
  const note = "After this change nothing reads rows in src/app.tsx; it stays in the source.";
  expect(h.states.at(-1)).toMatchObject({
    built: [
      'change "bold" <b> in App (src/app.tsx)',
      REMOVED_LINE,
      'change "Item" <em> in App (src/app.tsx)',
      REMOVED_LINE,
      `note: ${note}`,
    ],
  });
  // The change-all question comes after the review; the save sends the answer.
  expect(asked.pending!.state).toMatchObject({ kind: "element-scope" });
  const done = await h.answer(asked, { option: "all" });
  expect([done.next, done.summary]).toEqual([
    { kind: "done" },
    'Changed "bold" <b> in App (src/app.tsx): removed; "Item" <em> in App (src/app.tsx): removed. ' +
      note,
  ]);
  expect(h.sets()).toEqual([[bold, { kind: "nf-edit", nfEdit: { ...item, scope: "all" } }]]);
});

test("KST_EDIT_INSIDE_TEMPLATE_INSTANCE is worded by its reason: the element inside an instance, the instance's reference, the code a change takes away, the code a move carries", async () => {
  const picks = { "edit-target": /JSX element <b> /u };
  const inside = (reason?: string): SourceEditCheckV1 => ({
    kind: "refused",
    diagnostics: [
      {
        code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
        fault: "user",
        message: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
        repair: {
          id: "edit-template-instance",
          params: {
            instance: "i:owned",
            path: "src/app.tsx",
            name: "Owned",
            ...(reason === undefined ? {} : { reason }),
          },
        },
      },
    ] as never,
  });
  const B = 'the element "big" <b> in App (src/app.tsx)';
  for (const [changes, reason, detail] of [
    [
      ["remove"],
      "inside",
      `${B} is inside template instance i:owned, which the classifier changes only through its slots`,
    ],
    [
      ["remove"],
      "reference",
      `${B} is, or is inside, the reference to template instance i:owned, whose update rewrites it; the classifier changes the instance only through its slots`,
    ],
    [
      ["remove"],
      "holds",
      `removing ${B} would also remove template instance i:owned, which the classifier changes only through its slots`,
    ],
    [
      ["label"],
      "holds",
      `this change of ${B} would also replace template instance i:owned, which the classifier changes only through its slots`,
    ],
    [
      ["remove"],
      "carried",
      `moving ${B} would also move or export code of template instance i:owned, which the classifier changes only through its slots`,
    ],
  ] as const) {
    const h = await elementEditHarness({
      files: REMOVE_FILES,
      changes,
      picks,
      check: () => inside(reason),
    });
    expect(
      (await h.run({ route: "classifier-then-agent" })).next,
      `${changes[0]} ${reason}`,
    ).toMatchObject({
      kind: "handoff",
      prompt: expect.stringContaining(`${detail}; nothing was saved`),
    });
    expect(h.mutate).not.toHaveBeenCalled();
  }
});

// Remove and move: the element's facts are the host's, its check is scripted. <s> sits
// in a render callback (unknown scope); Twice renders twice, Panel once, Row once per item; Boxed is unused.
const STRUCTURE_FILES = [
  {
    path: "src/app.tsx",
    source: `import { For } from "solid-js";
import { Button, Card, Separator } from "karst/catalog";
import { Panel, Row, Twice } from "./parts";
const rows = [1];
export function App() {
  const columns = [{ cell: () => <p><s>Cell</s></p> }];
  void columns;
  return <main>
    <h1>Title</h1>
    <button>Save</button>
    <section><h2>Side</h2></section>
    <ul><li>First</li></ul>
    <img src="a.png" />
    <footer></footer>
    <h3>Hi <small>there</small></h3>
    <textarea></textarea>
    <Separator />
    <Button>Go</Button>
    <Card><p>Note</p></Card>
    <Panel />
    <Twice /><Twice />
    <For each={rows}>{() => <article><b>Row</b><i>More</i></article>}</For>
    <For each={rows}>{() => <Row />}</For>
  </main>;
}
`,
  },
  {
    path: "src/parts.tsx",
    source: `export function Panel() { return <div><span>Panel text</span></div>; }
export function Twice() { return <div><em>Twice text</em></div>; }
export function Row() { return <div><a href="/">Open</a></div>; }
export function Boxed() { return <aside><i>Boxed</i></aside>; }
`,
  },
];
const SAVE_LABEL = '"Save" <button> in App (src/app.tsx)';
const TITLE_LABEL = '"Title" <h1> in App (src/app.tsx)';
const MOVE_SAVE = { "edit-target": /JSX element <button> /u };
/** A move of the save button somewhere else: into the element whose option matches `into`, at `at`. */
const movingInto = (into: RegExp, at?: ScriptedPick) => ({
  files: STRUCTURE_FILES,
  changes: ["move"] as const,
  message: "move the save button",
  picks: {
    ...MOVE_SAVE,
    "edit-move-position": "elsewhere",
    "edit-move-into": into,
    ...(at === undefined ? {} : { "edit-move-at": at }),
  },
});
const FRESH =
  "It is rebuilt in its new place, so state it holds itself, such as an open menu, starts fresh.";

test("a removal asks all for an element a component used twice renders, asks for one whose scope is unknown, and hands off an instance's member; comment loss is said plainly", async () => {
  for (const [opening, question] of [
    ["<em>", '"Twice text" <em> in Twice (src/parts.tsx) appears'],
    ["<s>", '"Cell" <s> in App (src/app.tsx) may appear'],
  ] as const) {
    const h = await elementEditHarness({
      files: STRUCTURE_FILES,
      changes: ["remove"],
      picks: { "edit-target": new RegExp(`JSX element ${opening} `, "u") },
    });
    const asked = await h.run();
    expect(asked.pending!.question, opening).toBe(
      `The element ${question} in more than one place. ` +
        "This change (remove the element and everything written inside it) applies to every place it appears. Change all, or leave it?",
    );
    const all = await h.answer(asked, { option: "all" });
    expect(all.next, opening).toEqual({ kind: "done" });
    expect(h.edits(), opening).toEqual([
      [
        "nf-edit",
        { operations: [{ kind: "jsx.remove", target: h.handle(opening) }], scope: "all" },
        undefined,
      ],
    ]);
  }
  // The element read places <em> inside the instance that owns Twice: the change is outside the classifier.
  const member = await elementEditHarness({
    files: STRUCTURE_FILES,
    changes: ["remove"],
    owned: ["<div><em>"],
    hideOwned: true,
    picks: { "edit-target": /JSX element <em> / },
  });
  expect((await member.run({ route: "classifier-then-agent" })).next).toMatchObject({
    kind: "handoff",
    prompt: expect.stringContaining(
      '(unsupported-target); the element "Twice text" <em> in Twice (src/parts.tsx) is inside template instance i:owned, which the classifier changes only through its slots; nothing was saved',
    ),
  });
  expect([member.checks, member.mutate.mock.calls]).toEqual([[], []]);
  // A comment the removal would lose: the executor's typed reason, in plain words.
  const comment = await elementEditHarness({
    files: STRUCTURE_FILES,
    changes: ["remove"],
    picks: MOVE_SAVE,
    check: () => ({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_EDIT_OPERATION_REFUSED",
          fault: "user",
          message: "KST_EDIT_OPERATION_REFUSED: a comment would be dropped",
          repair: {
            id: "fix-nf-operation",
            params: { reason: "comment-placement", path: "src/app.tsx" },
          },
        },
      ] as never,
    }),
  });
  expect((await comment.run()).next).toMatchObject(
    leaves(
      "unsupported-target",
      `the host cannot make this change to the element ${SAVE_LABEL}: ` +
        "a comment written in it or next to it would be lost or end up in the wrong place; nothing was saved",
    ),
  );
  expect(comment.mutate).not.toHaveBeenCalled();
});

test("a move among its parent's children asks the position by the elements beside it, and saves one jsx.move with nothing said about state", async () => {
  const h = await elementEditHarness({
    files: STRUCTURE_FILES,
    changes: ["move"],
    message: "move the save button above the title",
    picks: { ...MOVE_SAVE, "edit-move-position": /^Right before "Title" <h1> / },
  });
  const outcome = await h.run();
  const where = `to right before ${TITLE_LABEL}`;
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    `Changed ${SAVE_LABEL}: moved ${where}`,
  ]);
  // The question offers the start, the end, before and after each other child of <main>, somewhere else and none; the element itself is not a place.
  const position = h.requests[3]!["edit-move-position"]!;
  expect(position.instructions).toMatch(
    /^The latest request moves one element \(see element\) that [^\n]*<main> in App \(src\/app\.tsx\) holds \(see parent\)\. Where does it go\?$/u,
  );
  const criteria = Object.values(position.criteria!);
  expect(criteria.slice(0, 4)).toEqual([
    expect.stringMatching(/^At the start: before everything else in /u),
    expect.stringMatching(/^At the end: after everything else in /u),
    `Right before ${TITLE_LABEL}`,
    `Right after ${TITLE_LABEL}`,
  ]);
  expect(criteria.some((criterion) => criterion.includes("<button>"))).toBe(false);
  expect(criteria.slice(-2)).toEqual([
    expect.stringMatching(/^Somewhere else: into another element, out of /u),
    "None of these: the request does not say where the element goes",
  ]);
  expect(h.states.at(-1)).toMatchObject({
    built: [`change ${SAVE_LABEL}`, `  move the element ${where}`],
  });
  const move = {
    operations: [
      {
        kind: "jsx.move",
        target: h.handle("<button"),
        parent: h.handle("<main"),
        placement: { kind: "before", sibling: h.handle("<h1") },
      },
    ],
  };
  expect(h.checks).toEqual([move]);
  expect(h.edits()).toEqual([["nf-edit", move, undefined]]);
  // To where it is: the check finds nothing to change, and nothing is saved.
  const same = await elementEditHarness({
    files: STRUCTURE_FILES,
    changes: ["move"],
    picks: { ...MOVE_SAVE, "edit-move-position": /^Right after "Title" <h1> / },
    check: () => checked({ changed: false }),
  });
  expect(await same.run()).toMatchObject({
    next: { kind: "done" },
    summary: "The element is already there; nothing was changed",
  });
  expect(same.mutate).not.toHaveBeenCalled();
  // A request that does not say where leaves the classifier.
  const nowhere = await elementEditHarness({
    files: STRUCTURE_FILES,
    changes: ["move"],
    picks: { ...MOVE_SAVE, "edit-move-position": "none" },
  });
  expect((await nowhere.run()).next).toMatchObject(
    leaves("missing-value", "the request does not say where the element goes; nothing was saved"),
  );
  expect([nowhere.checks, nowhere.mutate.mock.calls]).toEqual([[], []]);
});

test("a move somewhere else asks the element it goes into among those that hold it once, then the place there; it starts fresh, and declarations it takes to another module are said", async () => {
  const h = await elementEditHarness(
    movingInto(/^JSX element <section> /u, /^Right after "Side" <h2> /u),
  );
  const outcome = await h.run();
  const placed = `into "Side" <section> in App (src/app.tsx), right after "Side" <h2> in App (src/app.tsx)`;
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    `Changed ${SAVE_LABEL}: moved ${placed}. ${FRESH}`,
  ]);
  expect(h.sent().slice(3, 6)).toEqual([
    ["edit-move-position"],
    ["edit-move-into"],
    ["edit-move-at"],
  ]);
  // Neither the element, its parent, a void element, a project component nor <For> is a place it can go into; a catalog component that shows its children once is.
  const into = Object.values(h.requests[4]!["edit-move-into"]!.criteria!);
  for (const tag of [
    "<button>",
    "<main>",
    "<img>",
    "<textarea>",
    "<Panel>",
    "<Twice>",
    "<Row>",
    "<For>",
  ]) {
    expect(
      into.some((criterion) => criterion.startsWith(`JSX element ${tag} `)),
      tag,
    ).toBe(false);
  }
  // A polymorphic catalog component is offered: its use decides its element once it is read.
  for (const tag of ["<section>", "<Card>", "<footer>", "<li>", "<article>", "<Separator>"])
    expect(
      into.some((criterion) => criterion.startsWith(`JSX element ${tag} `)),
      tag,
    ).toBe(true);
  expect(Object.values(h.requests[5]!["edit-move-at"]!.criteria!)).toEqual([
    "At the start: before everything else in it",
    "At the end: after everything else in it",
    'Right before "Side" <h2> in App (src/app.tsx)',
    'Right after "Side" <h2> in App (src/app.tsx)',
    "None of these: the request does not say where the element goes",
  ]);
  expect(h.states.at(-1)).toMatchObject({
    built: [`change ${SAVE_LABEL}`, `  move the element ${placed}`, `  note: ${FRESH}`],
  });
  expect(h.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          {
            kind: "jsx.move",
            target: h.handle("<button"),
            parent: h.handle("<section"),
            placement: { kind: "after", sibling: h.handle("<h2") },
          },
        ],
      },
      undefined,
    ],
  ]);
  // An empty element takes it with no position question.
  const empty = await elementEditHarness(movingInto(/^JSX element <footer> /u));
  expect((await empty.run()).summary).toBe(
    `Changed ${SAVE_LABEL}: moved into <footer> in App (src/app.tsx). ${FRESH}`,
  );
  expect(empty.sent().flat()).not.toContain("edit-move-at");
  expect(empty.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          {
            kind: "jsx.move",
            target: empty.handle("<button"),
            parent: empty.handle("<footer"),
            placement: { kind: "last" },
          },
        ],
      },
      undefined,
    ],
  ]);
  // To another module: what the check says moved or was exported with it.
  const across = await elementEditHarness({
    ...movingInto(/^JSX element <div> [^\n]*Panel/u, "last"),
    check: () =>
      checked({
        operations: [
          {
            status: "changed",
            units: [],
            declarations: [
              { name: "rows", change: "moved", from: "src/app.tsx", to: "src/parts.tsx" },
              { name: "limit", change: "exported", from: "src/app.tsx", to: "src/parts.tsx" },
              { name: "size", change: "exported", from: "src/app.tsx", to: "src/parts.tsx" },
            ],
          },
        ] as never,
      }),
  });
  const carried =
    "rows moves with it from src/app.tsx to src/parts.tsx, since nothing else reads it. src/app.tsx now exports limit and size, and src/parts.tsx imports them.";
  expect((await across.run()).summary).toBe(
    `Changed ${SAVE_LABEL}: moved into "Panel text" <div> in Panel (src/parts.tsx), at its end. ${FRESH} ${carried}`,
  );
  // None of the elements listed leaves the classifier.
  const unlisted = await elementEditHarness(movingInto(/^None of these/u));
  expect((await unlisted.run()).next).toMatchObject(
    leaves(
      "no-target",
      "the request moves the element into something that is not among the elements classifier can move it into; nothing was saved",
    ),
  );
  expect(unlisted.mutate).not.toHaveBeenCalled();
});

test("a move keeps how often the element is shown: within one loop item it asks all; across definitions or render scopes, and where HTML refuses it, it is unsupported before the check", async () => {
  const h = await elementEditHarness({
    files: STRUCTURE_FILES,
    changes: ["move"],
    picks: {
      "edit-target": /JSX element <b> /u,
      "edit-move-position": "elsewhere",
      "edit-move-into": /^JSX element <i> [\s\S]*More/u,
      "edit-move-at": "first",
    },
  });
  const asked = await h.run();
  expect(asked.pending!.question).toBe(
    'The element "Row" <b> in App (src/app.tsx) appears in more than one place. ' +
      'This change (move the element into "More" <i> in App (src/app.tsx), at its start) applies to every place it appears. Change all, or leave it?',
  );
  const move = {
    operations: [
      {
        kind: "jsx.move",
        target: h.handle("<b>"),
        parent: h.handle("<i>"),
        placement: { kind: "first" },
      },
    ],
    scope: "all",
  };
  expect(h.checks).toEqual([move]);
  expect((await h.answer(asked, { option: "all" })).next).toEqual({ kind: "done" });
  expect(h.edits()).toEqual([["nf-edit", move, undefined]]);
  const SAVE = `the move does not apply to the element ${SAVE_LABEL}: `;
  const COUNT =
    "may be shown a different number of times, so moving it would change how many times it is shown";
  const moving = (target: RegExp, into: RegExp) => ({
    files: STRUCTURE_FILES,
    changes: ["move"],
    picks: { "edit-target": target, "edit-move-position": "elsewhere", "edit-move-into": into },
  });
  for (const [name, script, detail] of [
    [
      "item root",
      {
        files: STRUCTURE_FILES,
        changes: ["move"],
        picks: { "edit-target": /JSX element <article> /u },
      },
      "it is what a list renders for each of its items; moving one is a change to the list's data",
    ],
    [
      "holder",
      {
        files: STRUCTURE_FILES,
        changes: ["move"],
        picks: { "edit-target": /JSX element <main> /u },
      },
      "it is not directly among an element's children",
    ],
    [
      "scope",
      movingInto(/^JSX element <b> /u),
      `${SAVE}"Row" <b> in App (src/app.tsx) is shown once for each item of a list and the element is not, so moving it would change how many times it is shown`,
    ],
    // Derived rule 2 across definitions: a component a loop renders, a component used twice, a render callback.
    [
      "out of a looped component",
      moving(/JSX element <a> /u, /^JSX element <footer> /u),
      `the element and <footer> in App (src/app.tsx) ${COUNT}`,
    ],
    [
      "into a looped component",
      moving(/JSX element <h2> /u, /^JSX element <div> [^\n]*Row/u),
      `the element and "Open" <div> in Row (src/parts.tsx) ${COUNT}`,
    ],
    [
      "out of a component used twice",
      moving(/JSX element <em> /u, /^JSX element <footer> /u),
      `the element and <footer> in App (src/app.tsx) ${COUNT}`,
    ],
    [
      "into a render callback",
      movingInto(/^JSX element <p> [\s\S]*Cell/u),
      `${SAVE}the element and "Cell" <p> in App (src/app.tsx) ${COUNT}`,
    ],
    [
      "instance",
      { ...movingInto(/^JSX element <i> [^\n]*Boxed/u), owned: ["<aside>"], hideOwned: true },
      `${SAVE}"Boxed" <i> in Boxed (src/parts.tsx) is inside template instance i:owned`,
    ],
    [
      "unwritable",
      {
        ...movingInto(/^JSX element <span> /u),
        writable: (path: string) => path === "src/app.tsx",
      },
      `${SAVE}this target cannot write src/parts.tsx, which holds "Panel text" <span>`,
    ],
    ["content model", movingInto(/^JSX element <ul> /u), `${SAVE}HTML does not allow it there: `],
    // A catalog component's children land in its <div>, which an <li> cannot be.
    [
      "catalog children",
      moving(/JSX element <li> [\s\S]*First/u, /^JSX element <Card> /u),
      "HTML does not allow it there: a <li> belongs directly in",
    ],
    // With no `as`, a polymorphic catalog component is its table's element: Separator an <hr>, Button a <button>.
    [
      "void catalog",
      movingInto(/^JSX element <Separator> /u),
      `${SAVE}it cannot go into <Separator> in App (src/app.tsx): Separator shows what is written inside it in a <hr>, which cannot hold elements`,
    ],
    [
      "catalog button",
      movingInto(/^JSX element <Button> /u),
      `${SAVE}HTML does not allow it there: a <button> may not hold an interactive element such as <button>`,
    ],
    // A component's element is unknown, but a <ul> holds only items.
    [
      "unknown into a list",
      moving(/JSX element <Panel> /u, /^JSX element <ul> /u),
      "HTML does not allow it there: a <ul> holds only <li>, and the classifier cannot tell which element this one becomes",
    ],
  ] as const) {
    const run = await elementEditHarness(script as Parameters<typeof elementEditHarness>[0]);
    expect((await run.run()).next, name).toMatchObject(leaves("unsupported-target", detail));
    expect([run.checks, run.mutate.mock.calls], name).toEqual([[], []]);
  }
  // The element itself and what it holds are no place to go.
  const section = await elementEditHarness(
    moving(/JSX element <section> /u, /^None of these/u) as Parameters<
      typeof elementEditHarness
    >[0],
  );
  expect((await section.run()).next).toMatchObject(leaves("no-target", "nothing was saved"));
  const offered = Object.values(
    section.requests.find((questions) => questions["edit-move-into"] !== undefined)![
      "edit-move-into"
    ]!.criteria!,
  );
  expect(offered.some((criterion) => /^JSX element <(?:section|h2)> /u.test(criterion))).toBe(
    false,
  );
  // Beside text alone, an element still has the start and the end of its parent.
  const small = await elementEditHarness({
    files: STRUCTURE_FILES,
    changes: ["move"],
    picks: { "edit-target": /JSX element <small> /u, "edit-move-position": "first" },
  });
  expect((await small.run()).next).toEqual({ kind: "done" });
  expect(Object.keys(small.requests[3]!["edit-move-position"]!.criteria!)).toEqual([
    "first",
    "last",
    "elsewhere",
    "none",
  ]);
  expect(small.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          {
            kind: "jsx.move",
            target: small.handle("<small"),
            parent: small.handle("<h3"),
            placement: { kind: "first" },
          },
        ],
      },
      undefined,
    ],
  ]);
  // A capture the check foresees is the executor's, said plainly and handed off before the review.
  const capture = await elementEditHarness({
    ...movingInto(/^JSX element <section> /u, "first"),
    check: () => ({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_EDIT_OPERATION_REFUSED",
          fault: "user",
          message: "KST_EDIT_OPERATION_REFUSED: rows would resolve elsewhere",
          repair: { id: "fix-nf-operation", params: { reason: "capture", path: "src/app.tsx" } },
        },
      ] as never,
    }),
  });
  const handed = await capture.run({ route: "classifier-then-agent" });
  expect(handed.next).toMatchObject({
    kind: "handoff",
    prompt: expect.stringContaining(
      `the host cannot make this change to the element ${SAVE_LABEL}: ` +
        "it reads a name that would mean something else, or nothing, in its new place; nothing was saved",
    ),
  });
  expect(capture.sent().flat()).not.toContain("review1-leftover");
});

test("a set's move into or beside a target the request removes leaves the classifier before the review, and the check's move collision is said plainly", async () => {
  const SECTION = /The thing: the element "Side" <section> /u;
  const SAVE = /The thing: the element "Save" <button> /u;
  const intoSide = {
    "edit-move-position": "elsewhere",
    "edit-move-into": /^JSX element <h2> /u,
    "edit-move-at": "first",
  };
  const h = await elementEditHarness({
    files: STRUCTURE_FILES,
    message: "remove the side section and move the save button into its heading",
    nouls: { "edit-several": 1 },
    said: [
      [SECTION, 1],
      [SAVE, 1],
    ],
    picks: { "edit-count": "two" },
    about: [
      { thing: SECTION, changes: { remove: 1 } },
      { thing: SAVE, changes: { move: 1 }, picks: intoSide },
    ],
  });
  const asked = await h.run();
  const outcome =
    asked.pending === undefined
      ? asked
      : await h.answer(asked, {
          value: { targets: switchesOf(asked).keys.filter((key) => key !== "not-listed") },
        });
  expect(outcome.next).toMatchObject(
    leaves(
      "several-targets",
      `${SAVE_LABEL} would move to a place inside "Side" <section> in App (src/app.tsx), which the request removes, so the two changes cannot be made together; nothing was saved`,
    ),
  );
  expect(h.sent().flat()).not.toContain("review1-leftover");
  expect([h.checks, h.mutate.mock.calls]).toEqual([[], []]);
  // What the controller does not see, the check's KST_BATCH_CONFLICT says.
  const collide = await elementEditHarness({
    files: STRUCTURE_FILES,
    message: "remove the title and move the save button",
    nouls: { "edit-several": 1 },
    said: [
      [/The thing: the element "Title" <h1> /u, 1],
      [SAVE, 1],
    ],
    picks: { "edit-count": "two" },
    about: [
      { thing: /The thing: the element "Title" <h1> /u, changes: { remove: 1 } },
      { thing: SAVE, changes: { move: 1 }, picks: { "edit-move-position": "last" } },
    ],
    check: (edit) =>
      "batch" in edit
        ? {
            kind: "refused",
            entries: [0, 1],
            diagnostics: [
              {
                code: "KST_BATCH_CONFLICT",
                fault: "user",
                message: "KST_BATCH_CONFLICT",
                repair: {
                  id: "fix-batch-conflict",
                  params: { reason: "move-destination", entries: [0, 1] },
                },
              },
            ] as never,
          }
        : checked(),
  });
  const pending = await collide.run();
  const ended =
    pending.pending === undefined
      ? pending
      : await collide.answer(pending, {
          value: { targets: switchesOf(pending).keys.filter((key) => key !== "not-listed") },
        });
  expect(ended.next).toMatchObject(
    leaves(
      "several-targets",
      `the changes of ${TITLE_LABEL} and ${SAVE_LABEL} cannot be made as one change: ` +
        "one of them would move into or beside an element the other removes or moves; nothing was saved",
    ),
  );
  expect(collide.mutate).not.toHaveBeenCalled();
  // What a set's move to another module does with the declarations it reads is its entry's in the one check of the batch.
  const TITLE = /The thing: the element "Title" <h1> /u;
  const carried = await elementEditHarness({
    files: STRUCTURE_FILES,
    message: "remove the title and move the save button into the panel",
    nouls: { "edit-several": 1 },
    said: [
      [TITLE, 1],
      [SAVE, 1],
    ],
    picks: { "edit-count": "two" },
    about: [
      { thing: TITLE, changes: { remove: 1 } },
      {
        thing: SAVE,
        changes: { move: 1 },
        picks: {
          "edit-move-position": "elsewhere",
          "edit-move-into": /^JSX element <div> [^\n]*Panel/u,
          "edit-move-at": "last",
        },
      },
    ],
    check: () =>
      checked({
        entries: [
          { changed: true },
          {
            changed: true,
            declarations: [
              { name: "rows", change: "moved", from: "src/app.tsx", to: "src/parts.tsx" },
            ],
          },
        ],
      }),
  });
  const both = await carried.run();
  const saved =
    both.pending === undefined
      ? both
      : await carried.answer(both, {
          value: { targets: switchesOf(both).keys.filter((key) => key !== "not-listed") },
        });
  const note = "rows moves with it from src/app.tsx to src/parts.tsx, since nothing else reads it.";
  expect(saved.next).toEqual({ kind: "done" });
  expect(saved.summary).toContain(note);
  expect(carried.states.at(-1)).toMatchObject({
    built: expect.arrayContaining([`  note: ${note}`]),
  });
  expect(carried.checks).toHaveLength(1);
  expect("batch" in carried.checks[0]!).toBe(true);
});

test("the declaration family holds each value the classifier may change outside template instances in a writable module, keyed in the facts' order; an instance holds its own", async () => {
  const files = [
    {
      path: "src/app.tsx",
      source: `import { createSignal } from "solid-js";
import { LIMIT } from "./limits";
import { OWNED } from "./owned";
export const PAGE_SIZE = 20;
const rows = [1, 2];
export function App() {
  const [count, setCount] = createSignal(0);
  return <p onClick={() => setCount(count() + 1)}>{count()}{PAGE_SIZE}{rows.length}{LIMIT}{String(OWNED)}</p>;
}
`,
    },
    { path: "src/limits.ts", source: 'export const LIMIT = "max";\n' },
    { path: "src/owned.ts", source: "export const OWNED = true;\n" },
  ];
  const { norm, semantic } = await elementFacts(files);
  const renderScope = sourceRenderScopesV1({
    catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
    files: norm.files,
    entry: { path: "src/app.tsx", name: "App" },
  });
  const owned: CatalogOwnedDeclarationV1[] = [
    { instance: "i:owned", path: "src/owned.ts", name: "OWNED", index: 0 },
  ];
  const facts = async (address: AuthoredSiteAddress) => {
    const row = resolveAuthoredSiteAddress(semantic.roster, address, "declaration");
    const path =
      row.ref.container.kind === "module"
        ? row.ref.container.modulePath
        : row.ref.container.declaration.modulePath;
    return sourceDeclarationFactsV1({
      files: norm.files,
      owned,
      writable: (at) => at !== "src/limits.ts",
      executor: "esm",
      renderScope,
      declaration: {
        kind: "node",
        path,
        id: row.contentId,
        occurrence: row.occurrencePath.map((step) => step.index),
      },
    });
  };
  const read = await declarationCandidatesV1(sourceCandidatesV1(semantic), facts);
  if ("refused" in read) throw new Error("refused");
  const { family, held } = read;
  expect(family.map(({ key, label, facts }) => [key, label, facts.form])).toEqual([
    ["d0", "PAGE_SIZE = 20 in src/app.tsx", "const"],
    ["d1", "count, setCount starts at 0 in App (src/app.tsx)", "signal"],
  ]);
  // The value an instance owns is held by it, for what the instance is said to contain; one in an unwritable module is neither.
  expect(held).toEqual([{ instance: "i:owned", label: "OWNED = true in src/owned.ts" }]);
  expect(family[1]!.description).toBe(
    "the signal count, setCount starts at 0 in App (src/app.tsx), written as:\nconst [count, setCount] = createSignal(0);",
  );
  // A refused read ends the family with that refusal.
  const refused = { refused: [{ code: "KST_SOURCE_TARGET_STALE", message: "moved" }] };
  expect(await declarationCandidatesV1(sourceCandidatesV1(semantic), async () => refused)).toBe(
    refused,
  );
});

// Value edits: a module-level constant read in two
// places, a text and a flag, a signal in the entry component, and a value template instance
// `i:owned` owns when the case says so. The declaration reads are the host's own functions.
const VALUE_FILES = [
  {
    path: "src/app.tsx",
    source: `import { createSignal } from "solid-js";
import { Owned } from "./owned";
export const PAGE_SIZE = 20;
const TITLE = "Orders";
const COMPACT = false;
export function App() {
  const [count, setCount] = createSignal(0);
  return <main class={COMPACT ? "compact" : "wide"}>
    <h1>{TITLE}</h1>
    <p>{PAGE_SIZE} per page</p>
    <button onClick={() => setCount(count() + PAGE_SIZE)}>{count()}</button>
    <Owned />
  </main>;
}
`,
  },
  {
    path: "src/owned.tsx",
    source: `export function Owned() {
  const LIMIT = 5;
  return <aside>{LIMIT}</aside>;
}
`,
  },
];
const VALUE_CRITERION =
  "Change a value written in the code: what a constant is set to, such as a page size, or the value a signal starts at, such as where a counter starts";
const PAGE_SIZE = /^The constant PAGE_SIZE /u;
const COUNTER = /^The signal count, setCount /u;
const HEADING = /^JSX element <h1> /u;
/** One expression.replace of a declaration's literal. */
const replacing = (target: unknown, source: string, scope?: "all") => ({
  operations: [{ kind: "expression.replace", target, source }],
  ...(scope === undefined ? {} : { scope }),
});
const VALUE_ALONE =
  "the classifier changes a value only on its own, not beside other changes; nothing was saved";

test("a constant's number: the round asks the new value and whether the request changes one, the module-level constant asks all with how many places read it, and one expression.replace saves with scope all", async () => {
  const h = await elementEditHarness({
    files: VALUE_FILES,
    values: true,
    changes: [],
    message: "make the page size 50",
    picks: { "edit-target": PAGE_SIZE, "edit-decl-value": /^The number 50$/u },
  });
  const asked = await h.run();
  expect(asked.pending!.question).toBe(
    "The constant PAGE_SIZE in src/app.tsx is set to 20. It is written outside any component, and 2 places read it. " +
      "This change (value: 50) applies to every place that reads it. Change all, or leave it?",
  );
  expect(asked.pending!.state).toMatchObject({
    kind: "element-scope",
    target: "d0",
    subject: "value",
  });
  // The edit round holds the values among the targets, every capability (a number in the request adds the prop number question), the new value,
  // whether the request changes a value, and the leftover check.
  const ids = EDIT_ROUND_IDS.slice(0, -1);
  ids.splice(ids.indexOf("edit-cap-prop") + 1, 0, "edit-prop-number");
  expect(h.sent()[2]).toEqual([...ids, "edit-decl-value", "edit-cap-value", "edit-leftover"]);
  const round = h.requests[2]!;
  const criteria = Object.values(round["edit-target"]!.criteria!);
  expect(criteria.filter((criterion) => /^The (?:constant|signal) /u.test(criterion))).toEqual([
    "The constant PAGE_SIZE = 20 in src/app.tsx, written as:\nexport const PAGE_SIZE = 20;",
    'The constant TITLE = "Orders" in src/app.tsx, written as:\nconst TITLE = "Orders";',
    "The constant COMPACT = false in src/app.tsx, written as:\nconst COMPACT = false;",
    "The signal count, setCount starts at 0 in App (src/app.tsx), written as:\nconst [count, setCount] = createSignal(0);",
    "The constant LIMIT = 5 in Owned (src/owned.tsx), written as:\nconst LIMIT = 5;",
  ]);
  expect(round["edit-decl-value"]!.criteria).toMatchObject({ n0: "The number 50" });
  expect(Object.keys(round["edit-decl-value"]!.criteria!)).toEqual(["n0", "true", "false", "none"]);
  expect(round["edit-cap-value"]!.type).toBe("noul");
  expect(h.states[2]!.changes).toContain(VALUE_CRITERION);
  // Checked with the scope the save sends, before the review, which reads the change.
  const replace = replacing(h.valueFacts("export const PAGE_SIZE").literal, "50", "all");
  expect(h.checks).toEqual([replace]);
  expect(h.states.at(-1)).toMatchObject({
    built: ["change PAGE_SIZE = 20 in src/app.tsx", "  value: 50"],
    review_round: 1,
  });
  const left = await h.answer(asked, { option: "leave" });
  expect([left.next, left.summary]).toEqual([
    { kind: "done" },
    "Left the value as it is; nothing was changed",
  ]);
  expect(h.mutate).not.toHaveBeenCalled();
  const done = await h.answer(asked, { option: "all" });
  expect([done.next, done.summary]).toEqual([
    { kind: "done" },
    "Changed PAGE_SIZE in src/app.tsx from 20 to 50",
  ]);
  expect(h.edits()).toEqual([["nf-edit", replace, undefined]]);
});

test("a signal's start value says what its executor does: ESM applies the new value from the component's next start; the interpreter, as every program runs, resets it", async () => {
  for (const [executor, note] of [
    [
      "esm",
      "The new value applies when App next starts; a App already on the page may keep its current value until then.",
    ],
    ["interpreter", "The signal resets to the new value."],
  ] as const) {
    const h = await elementEditHarness({
      files: VALUE_FILES,
      values: true,
      executor,
      changes: [],
      message: "start the counter at 5",
      picks: { "edit-target": COUNTER, "edit-decl-value": /^The number 5$/u },
    });
    const done = await h.run();
    // App renders once: no change-all question, and no scope.
    expect([done.next, done.summary], executor).toEqual([
      { kind: "done" },
      `Changed the start value of count, setCount in App (src/app.tsx) from 0 to 5. ${note}`,
    ]);
    const replace = replacing(h.valueFacts("const [count").literal, "5");
    expect([h.checks, h.edits()], executor).toEqual([[replace], [["nf-edit", replace, undefined]]]);
    expect(h.states.at(-1), executor).toMatchObject({
      built: [
        "change count, setCount starts at 0 in App (src/app.tsx)",
        "  start value: 5",
        `  note: ${note}`,
      ],
    });
  }
});

test("a text value is the exact quoted text, a flag is true or false, a negative number is written with its sign, and a value the code already has changes nothing", async () => {
  for (const [message, target, value, opening, source, line] of [
    [
      'call the page "Invoices"',
      /^The constant TITLE /u,
      /^The text "Invoices"$/u,
      "const TITLE",
      '"Invoices"',
      'value: "Invoices"',
    ],
    ["make it compact", /^The constant COMPACT /u, "true", "const COMPACT", "true", "value: true"],
    [
      "set the page size to -10",
      PAGE_SIZE,
      /^The number -10$/u,
      "export const PAGE_SIZE",
      "-10",
      "value: -10",
    ],
  ] as const) {
    const h = await elementEditHarness({
      files: VALUE_FILES,
      values: true,
      changes: [],
      message,
      picks: { "edit-target": target, "edit-decl-value": value },
    });
    const asked = await h.run();
    expect(asked.pending!.question, message).toContain(
      `It is written outside any component, and ${line.endsWith("-10") ? "2 places read" : "1 place reads"} it. ` +
        `This change (${line}) applies to every place that reads it.`,
    );
    const done = await h.answer(asked, { option: "all" });
    expect(done.next, message).toEqual({ kind: "done" });
    expect(h.edits(), message).toEqual([
      ["nf-edit", replacing(h.valueFacts(opening).literal, source, "all"), undefined],
    ]);
  }
  // Checked before a run nobody can answer refuses the change of more than one place.
  const generation = {
    kind: "generate",
    origin: "application",
    instructions: "run",
    runLine: "The run cannot ask.",
  } as const;
  for (const extra of [{}, { mode: "generation", generation }] as const) {
    const same = await elementEditHarness({
      files: VALUE_FILES,
      values: true,
      changes: [],
      message: "keep the page size at 20",
      picks: { "edit-target": PAGE_SIZE, "edit-decl-value": /^The number 20$/u },
    });
    expect(await same.run(extra)).toMatchObject({
      next: { kind: "done" },
      summary: "The code already has that value; nothing was changed",
    });
    expect([same.checks, same.mutate.mock.calls]).toEqual([[], []]);
  }
});

test("a run nobody can answer hands off a value change that applies in more than one place, before the check", async () => {
  const generation = {
    kind: "generate",
    origin: "application",
    instructions: "run",
    runLine: "The run cannot ask.",
  } as const;
  const h = await elementEditHarness({
    files: VALUE_FILES,
    values: true,
    changes: [],
    message: "make the page size 50",
    picks: { "edit-target": PAGE_SIZE, "edit-decl-value": /^The number 50$/u },
  });
  expect((await h.run({ mode: "generation", generation })).next).toMatchObject(
    leaves(
      "unsupported-target",
      "the change of PAGE_SIZE in src/app.tsx applies in more than one place, and changing every place needs a user's answer",
    ),
  );
  expect([h.checks, h.mutate.mock.calls]).toEqual([[], []]);
});

test("a value of another kind than the code's is unsupported before the check, and a request that states no value, or a change by an amount, is missing it", async () => {
  for (const [message, value, given] of [
    ['make the page size "fifty"', /^The text "fifty"$/u, 'the text "fifty"'],
    ["turn the page size on", "true", "true"],
  ] as const) {
    const h = await elementEditHarness({
      files: VALUE_FILES,
      values: true,
      changes: [],
      message,
      picks: { "edit-target": PAGE_SIZE, "edit-decl-value": value },
    });
    expect((await h.run()).next, message).toMatchObject(
      leaves(
        "unsupported-target",
        `the value change does not apply to PAGE_SIZE in src/app.tsx: ` +
          `the request gives ${given}, and the code holds a number there; the classifier changes a value only to another of the same kind; nothing was saved`,
      ),
    );
    expect([h.checks, h.mutate.mock.calls], message).toEqual([[], []]);
  }
  for (const message of ["change the page size", "increase the page size by 10"]) {
    const unstated = await elementEditHarness({
      files: VALUE_FILES,
      values: true,
      changes: [],
      message,
      picks: { "edit-target": PAGE_SIZE },
    });
    expect((await unstated.run()).next, message).toMatchObject(
      leaves(
        "missing-value",
        "the request states no new value as a number, a quoted text, true or false; nothing was saved",
      ),
    );
    expect(unstated.mutate, message).not.toHaveBeenCalled();
  }
});

test("a signal written outside any component is unsupported: the classifier changes the start value only of a signal inside a component", async () => {
  const files = [
    {
      path: "src/app.tsx",
      source: `import { createSignal } from "solid-js";
const [shared, setShared] = createSignal(1);
export function App() {
  return <button onClick={() => setShared(shared() + 1)}>{shared()}</button>;
}
`,
    },
  ];
  const h = await elementEditHarness({
    files,
    values: true,
    changes: [],
    message: "start it at 3",
    picks: {
      "edit-target": /^The signal shared, setShared /u,
      "edit-decl-value": /^The number 3$/u,
    },
  });
  expect((await h.run()).next).toMatchObject(
    leaves(
      "unsupported-target",
      "the value change does not apply to shared, setShared in src/app.tsx: " +
        "it is a signal written outside any component; the classifier changes the start value only of a signal inside a component; nothing was saved",
    ),
  );
  expect([h.checks, h.mutate.mock.calls]).toEqual([[], []]);
});

test("a value changes only on its own: an element's change with a value part, a value's change with an element part, and several things with a value part each leave the classifier unsaved", async () => {
  // The heading's text, and the counter's start the leftover check counts as listed.
  const heading = await elementEditHarness({
    files: VALUE_FILES,
    values: true,
    changes: ["label"],
    nouls: { "edit-cap-value": 1 },
    message: 'make the heading say "Totals" and start the counter at 5',
    picks: { "edit-target": HEADING, "edit-decl-value": /^The number 5$/u },
  });
  expect((await heading.run()).next).toMatchObject(
    leaves(
      "several-targets",
      `the request also changes a value written in the code; ${VALUE_ALONE}`,
    ),
  );
  // The counter's start, and the heading's text.
  const counter = await elementEditHarness({
    files: VALUE_FILES,
    values: true,
    changes: ["label"],
    nouls: { "edit-cap-value": 1 },
    message: 'start the counter at 5 and make the heading say "Totals"',
    picks: { "edit-target": COUNTER, "edit-decl-value": /^The number 5$/u },
  });
  expect((await counter.run()).next).toMatchObject(
    leaves("several-targets", `the request also asks for the text change; ${VALUE_ALONE}`),
  );
  // The user's form picks the heading and the button; the round said the request changes a value too.
  const several = await elementEditHarness({
    files: VALUE_FILES,
    values: true,
    changes: ["label"],
    nouls: { "edit-cap-value": 1 },
    message: 'make the heading say "Totals", the button say "Go" and start the counter at 5',
    picks: { "edit-target": { tie: [HEADING, /^JSX element <button> /u] } },
  });
  const form = await several.run();
  expect(switchesOf(form).keys).toEqual(["e1", "e3", "not-listed"]);
  expect((await several.answer(form, { value: { targets: ["e1", "e3"] } })).next).toMatchObject(
    leaves(
      "several-targets",
      `the request also changes a value written in the code; ${VALUE_ALONE}`,
    ),
  );
  for (const h of [heading, counter, several])
    expect([h.checks, h.mutate.mock.calls]).toEqual([[], []]);
});

test("a collection or a template instance as the one target changes no value: a value part the round read, or one asked once when the candidate answer forced the target, leaves the classifier unsaved", async () => {
  const left = leaves(
    "several-targets",
    `the request also changes a value written in the code; ${VALUE_ALONE}`,
  );
  const base = {
    files: VALUE_FILES,
    values: true,
    changes: [],
    collections: [collectionRow("customers")],
    owned: ["<aside"],
  } as const;
  // Chosen in the round, which asked whether the request changes a value.
  for (const [message, target] of [
    [
      "add a phone field to customers and set the page size to 50",
      /^Add fields to the collection customers/u,
    ],
    [
      "make the owned banner red and set the page size to 50",
      /^Owned \(library:Banner\) in src\/owned\.tsx/u,
    ],
  ] as const) {
    const h = await elementEditHarness({
      ...base,
      message,
      nouls: { "edit-cap-value": 1 },
      said: [[/field called "phone"/u, 1]],
      picks: { "edit-target": target },
    });
    expect((await h.run()).next, message).toMatchObject(left);
    expect(h.sent()[2], message).toContain("edit-cap-value");
    expect(h.mutate, message).not.toHaveBeenCalled();
  }
  // Forced by the candidate answer: no round, so the question is asked on its own.
  for (const [message, thing] of [
    [
      "add a phone field to customers and set the page size to 50",
      /ask to add fields to the collection customers/u,
    ],
    ["make the owned banner red and set the page size to 50", /Owned \(library:Banner\)/u],
  ] as const) {
    const h = await severalHarness(
      [
        [thing, 1],
        [/field called "phone"/u, 1],
      ],
      "one",
      { ...base, message, nouls: { "edit-several": 1, "edit-cap-value": 1 } },
    );
    expect((await h.run()).next, message).toMatchObject(left);
    expect(h.sent().at(-1), message).toEqual(["edit-cap-value"]);
    expect(h.mutate, message).not.toHaveBeenCalled();
  }
});

test("a value a template instance owns is no target of its own: the instance lists it, and choosing the instance hands off naming it when no slot covers the change", async () => {
  const h = await elementEditHarness({
    files: VALUE_FILES,
    values: true,
    owned: ["<aside"],
    changes: [],
    message: "set the limit to 7",
    picks: {
      "edit-target": /^Owned \(library:Banner\) in src\/owned\.tsx/u,
      "edit-decl-value": /^The number 7$/u,
    },
  });
  const outcome = await h.run({ route: "classifier-then-agent" });
  expect(outcome.next).toMatchObject({
    kind: "handoff",
    prompt: expect.stringContaining(
      "no slot of template instance Owned (library:Banner) in src/owned.tsx (i:owned) makes the change the request asks for; nothing was saved",
    ),
  });
  const criteria = h.requests[2]!["edit-target"]!.criteria!;
  expect(criteria["i:owned"]).toBe(
    "Owned (library:Banner) in src/owned.tsx, a template instance containing the value LIMIT = 5 in Owned (src/owned.tsx), <aside>",
  );
  expect(
    Object.values(criteria).some((criterion) => criterion.startsWith("The constant LIMIT")),
  ).toBe(false);
  expect([h.checks, h.mutate.mock.calls]).toEqual([[], []]);
});

test("a tie between a value and an element is the user's form; the value picked there is asked its own value and saved alone, and beside another target, or with an element change the round read, it leaves the classifier", async () => {
  const h = await elementEditHarness({
    files: VALUE_FILES,
    values: true,
    changes: [],
    message: "make the page size 50",
    picks: {
      "edit-target": { tie: [PAGE_SIZE, /^JSX element <p> /u] },
      "edit-decl-value": /^The number 50$/u,
    },
  });
  const form = await h.run();
  const { keys } = switchesOf(form);
  expect(keys).toEqual(["e2", "d0", "not-listed"]);
  const asked = await h.answer(form, { value: { targets: ["d0"] } });
  // The value's own round: its value under its key; the round's other answers are recalled.
  expect(h.sent().at(-2)).toEqual(["d0-edit-decl-value"]);
  expect(asked.pending!.state).toMatchObject({
    kind: "element-scope",
    target: "d0",
    subject: "value",
    editTargets: ["d0"],
  });
  const done = await h.answer(asked, { option: "all" });
  expect([done.next, done.summary]).toEqual([
    { kind: "done" },
    "Changed PAGE_SIZE in src/app.tsx from 20 to 50",
  ]);
  expect(h.edits()).toEqual([
    ["nf-edit", replacing(h.valueFacts("export const PAGE_SIZE").literal, "50", "all"), undefined],
  ]);
  const both = await h.answer(form, { value: { targets: ["e2", "d0"] } });
  expect(both.next).toMatchObject(
    leaves(
      "several-targets",
      "the classifier changes PAGE_SIZE in src/app.tsx only on its own, not beside other changes; nothing was saved",
    ),
  );
  // The round read a text change as well: the value picked alone still leaves it unmade.
  const texted = await elementEditHarness({
    files: VALUE_FILES,
    values: true,
    changes: ["label"],
    message: 'make the page size 50 and the paragraph say "Per page"',
    picks: {
      "edit-target": { tie: [PAGE_SIZE, /^JSX element <p> /u] },
      "edit-decl-value": /^The number 50$/u,
    },
  });
  const picked = await texted.answer(await texted.run(), { value: { targets: ["d0"] } });
  expect(picked.next).toMatchObject(
    leaves("several-targets", `the request also asks for the text change; ${VALUE_ALONE}`),
  );
  expect(texted.mutate).not.toHaveBeenCalled();
});

test("a value in a component used in two places, inside a loop, or with unknown uses asks whether every use changes, and saves with scope all", async () => {
  const counter = `import { createSignal } from "solid-js";
function Counter() {
  const [count, setCount] = createSignal(0);
  return <button onClick={() => setCount(count() + 1)}>{count()}</button>;
}
`;
  for (const [app, question] of [
    [
      "export function App() {\n  return <main><Counter /><Counter /></main>;\n}\n",
      "Counter is used in more than one place. This change (start value: 5) applies to every use.",
    ],
    [
      'import { For } from "solid-js";\nexport function App() {\n  return <ul><For each={[1, 2]}>{() => <Counter />}</For></ul>;\n}\n',
      "Counter is used inside a loop, so it starts once for each item. This change (start value: 5) applies to every item.",
    ],
    [
      "export function App() {\n  return <main />;\n}\n",
      "Counter may be used in more than one place. This change (start value: 5) applies to every use.",
    ],
  ] as const) {
    const files = [
      {
        path: "src/app.tsx",
        source: `${counter}${app}`
          .replace(/^import \{ For \} from "solid-js";\n/mu, "")
          .replace(
            'import { createSignal } from "solid-js";',
            app.includes("For")
              ? 'import { createSignal, For } from "solid-js";'
              : 'import { createSignal } from "solid-js";',
          ),
      },
    ];
    const h = await elementEditHarness({
      files,
      values: true,
      changes: [],
      message: "start the counters at 5",
      picks: { "edit-target": COUNTER, "edit-decl-value": /^The number 5$/u },
    });
    const asked = await h.run();
    expect(asked.pending!.question, question).toBe(
      `The signal count, setCount in Counter (src/app.tsx) starts at 0. ${question} Change all, or leave it?`,
    );
    const done = await h.answer(asked, { option: "all" });
    expect([done.next, done.summary], question).toEqual([
      { kind: "done" },
      "Changed the start value of count, setCount in Counter (src/app.tsx) from 0 to 5. " +
        "The new value applies when Counter next starts; a Counter already on the page may keep its current value until then.",
    ]);
    const replace = replacing(h.valueFacts("const [count").literal, "5", "all");
    expect([h.checks, h.edits()], question).toEqual([
      [replace, replace],
      [["nf-edit", replace, undefined]],
    ]);
  }
});

test("on a count of one a value picked stands when every innermost yes element reads it; another element is the user's form", async () => {
  const PER_PAGE = /The thing: the element [^\n]*<p> /u;
  const more = {
    files: VALUE_FILES,
    values: true,
    changes: [],
    message: "make the page size 50",
    picks: { "edit-target": PAGE_SIZE, "edit-decl-value": /^The number 50$/u },
  } as const;
  // The main element holds the paragraph, so the paragraph is the one innermost yes answer.
  const MAIN_THING = /The thing: the element [^\n]*<main> /u;
  const read = await severalHarness(
    [
      [MAIN_THING, 1],
      [PER_PAGE, 1],
    ],
    "one",
    more,
  );
  expect((await read.run()).pending!.state).toMatchObject({
    kind: "element-scope",
    target: "d0",
    subject: "value",
  });
  const other = await severalHarness(
    [
      [MAIN_THING, 1],
      [PER_PAGE, 1],
      [/The thing: the element [^\n]*<h1> /u, 1],
    ],
    "one",
    more,
  );
  const form = await other.run();
  expect(switchesOf(form).labels).toEqual([
    expect.stringMatching(/<main> in App/u),
    expect.stringMatching(/<h1> in App/u),
    expect.stringMatching(/<p> in App/u),
    expect.stringMatching(/^PAGE_SIZE/u),
    "Something not listed",
  ]);
  expect(other.mutate).not.toHaveBeenCalled();
  // A value written in a component accounts only for the elements that read it, not for every
  // element of its component: a heading beside it is a second target.
  const files = [
    {
      path: "src/app.tsx",
      source: `export function App() {
  const pageSize = 10;
  return <section><h1>Tasks</h1><p>{pageSize} per page</p></section>;
}
`,
    },
  ];
  const SECTION = /The thing: the element [^\n]*<section> /u;
  const local = {
    ...more,
    files,
    message: 'make the page size 20 and rename the Tasks heading to "Todo"',
    picks: { "edit-target": /^The constant pageSize /u, "edit-decl-value": /^The number 20$/u },
  };
  const heading = await severalHarness(
    [
      [SECTION, 1],
      [/The thing: the element "Tasks" <h1> /u, 1],
    ],
    "one",
    local,
  );
  expect(switchesOf(await heading.run()).labels).toEqual([
    expect.stringMatching(/<section> in App/u),
    expect.stringMatching(/<h1> in App/u),
    expect.stringMatching(/^pageSize/u),
    "Something not listed",
  ]);
  expect(heading.mutate).not.toHaveBeenCalled();
  const reader = await severalHarness(
    [
      [SECTION, 1],
      [PER_PAGE, 1],
    ],
    "one",
    local,
  );
  expect((await reader.run()).pending?.form).not.toMatchObject({ step: "targets" });
});

test("a module-level constant nothing reads says so, and its change still asks", async () => {
  const files = [
    {
      path: "src/app.tsx",
      source: "export const SPARE = 1;\nexport function App() {\n  return <main>Hi</main>;\n}\n",
    },
  ];
  const h = await elementEditHarness({
    files,
    values: true,
    changes: [],
    message: "make spare 2",
    picks: { "edit-target": /^The constant SPARE /u, "edit-decl-value": /^The number 2$/u },
  });
  expect((await h.run()).pending!.question).toBe(
    "The constant SPARE in src/app.tsx is set to 1. It is written outside any component, and nothing reads it yet. Change it (value: 2), or leave it?",
  );
});

// Page tiers for values: a value written in a component that owns a picked or on-page element, or a
// module-level one such an element reads, is on that tier; the rest are on the project-wide question only.
const VALUE_PAGE_FILES = [
  {
    path: "src/app.tsx",
    source: `import { createRouter } from "@solidjs/router";
import { Orders } from "./orders";
import { Customers } from "./customers";
export const Router = createRouter({ routes: [{ path: "/orders", component: Orders }, { path: "/customers", component: Customers }] });
`,
  },
  {
    path: "src/orders.tsx",
    source: `import { createSignal } from "solid-js";
export const ORDER_LIMIT = 10;
export const ORDER_TITLE = "Orders";
export function Orders() {
  const [open, setOpen] = createSignal(false);
  return <article><h1>{ORDER_TITLE}</h1><button onClick={() => setOpen(!open())}>{ORDER_LIMIT}</button></article>;
}
`,
  },
  {
    path: "src/customers.tsx",
    source: `import { createSignal } from "solid-js";
export function Customers() {
  const [shown, setShown] = createSignal(3);
  return <article><h1>Customers</h1><p onClick={() => setShown(shown() + 1)}>{shown()}</p></article>;
}
`,
  },
];

test("values follow the page tiers: a picked or on-page element's component offers its own values and the module-level ones its elements read, then the project-wide question offers every value", async () => {
  const values = (
    h: {
      readonly requests: readonly Record<string, { readonly criteria?: Record<string, string> }>[];
    },
    id: string,
  ) =>
    Object.values(h.requests.find((questions) => id in questions)![id]!.criteria!)
      .filter((criterion) => /^The (?:constant|signal) /u.test(criterion))
      .map((criterion) => criterion.split(",")[0]);
  const page = await pageOf(VALUE_PAGE_FILES, {
    rows: [{ at: ["<button"], text: "10" }],
    picks: [{ at: ["<button"], text: "10" }],
    mounted: [["src/orders.tsx", "Orders"]],
  });
  const h = await elementEditHarness({
    files: VALUE_PAGE_FILES,
    values: true,
    changes: [],
    message: "start the customers at 4",
    picks: {
      "edit-page": "loaded",
      "edit-target": /^The signal shown, setShown /u,
      "edit-decl-value": /^The number 4$/u,
    },
  });
  const done = await h.run({ page });
  expect(
    h
      .sent()
      .slice(2)
      .map((ids) => ids[0]),
  ).toEqual(["edit-target-selected", "edit-target-on-page", "edit-target", "review1-leftover"]);
  // The picked button reads ORDER_LIMIT, and not ORDER_TITLE; the article the page shows around it holds the heading, which reads ORDER_TITLE.
  expect(values(h, "edit-target-selected")).toEqual([
    "The constant ORDER_LIMIT = 10 in src/orders.tsx",
    "The signal open",
  ]);
  expect(values(h, "edit-target-on-page")).toEqual([
    "The constant ORDER_LIMIT = 10 in src/orders.tsx",
    'The constant ORDER_TITLE = "Orders" in src/orders.tsx',
    "The signal open",
  ]);
  expect(values(h, "edit-target")).toEqual([
    "The signal shown",
    "The constant ORDER_LIMIT = 10 in src/orders.tsx",
    'The constant ORDER_TITLE = "Orders" in src/orders.tsx',
    "The signal open",
  ]);
  expect([done.next, done.summary]).toEqual([
    { kind: "done" },
    "Changed the start value of shown, setShown in Customers (src/customers.tsx) from 3 to 4. " +
      "The new value applies when Customers next starts; a Customers already on the page may keep its current value until then.",
  ]);
  // The picked button's component's signal, chosen on the first tier.
  const picked = await elementEditHarness({
    files: VALUE_PAGE_FILES,
    values: true,
    changes: [],
    message: "start it open",
    picks: {
      "edit-page": "loaded",
      "edit-target-selected": /^The signal open, setOpen /u,
      "edit-decl-value": "true",
    },
  });
  const opened = await picked.run({ page });
  expect(
    picked
      .sent()
      .slice(2)
      .map((ids) => ids[0]),
  ).toEqual(["edit-target-selected", "review1-leftover"]);
  const replace = replacing(picked.valueFacts("const [open").literal, "true");
  expect([opened.next, opened.summary]).toEqual([
    { kind: "done" },
    "Changed the start value of open, setOpen in Orders (src/orders.tsx) from false to true. " +
      "The new value applies when Orders next starts; a Orders already on the page may keep its current value until then.",
  ]);
  expect([picked.checks, picked.edits()]).toEqual([[replace], [["nf-edit", replace, undefined]]]);
});

test("none of the listed targets, values among them, names nothing the classifier can change", async () => {
  const h = await elementEditHarness({
    files: VALUE_FILES,
    values: true,
    changes: [],
    message: "make the logo spin",
  });
  expect((await h.run()).next).toMatchObject(
    leaves(
      "no-target",
      "the request names no collection, no template instance, no element and no value of this program that the classifier can change; nothing was saved",
    ),
  );
  expect(h.mutate).not.toHaveBeenCalled();
});

test("a long literal is clipped in what the options and labels show", async () => {
  const long = "x".repeat(60);
  const files = [
    {
      path: "src/app.tsx",
      source: `const NOTE = "${long}";\nexport function App() {\n  return <main>{NOTE}</main>;\n}\n`,
    },
  ];
  const h = await elementEditHarness({
    files,
    values: true,
    changes: [],
    message: "make the logo spin",
  });
  await h.run();
  const shown = `"${"x".repeat(38)}…`;
  expect(Object.values(h.requests[2]!["edit-target"]!.criteria!)).toContain(
    `The constant NOTE = ${shown} in src/app.tsx, written as:\nconst NOTE = "${long}";`,
  );
});

// Qualification: every edit kind on a program,
// the hide shapes the class reader refuses, a structural and a property edit saved as one change
// set, and a basis that moves between the check and the save.
const PROGRAM_FILES = [
  {
    path: "karst-programs/notes/Main.tsx",
    source: `import { createSignal } from "solid-js";
import { Button } from "karst/catalog";
export default function Main() {
  const [count, setCount] = createSignal(0);
  return <main>
    <h1>Notes</h1>
    <button onClick={() => setCount(count() + 1)}>Add</button>
    <section><h2>Side</h2></section>
    <Button class="px-8">Export</Button>
    <input type="number" min={1} />
    <p>{count()}</p>
  </main>;
}
`,
  },
];
const IN_MAIN = "in Main (karst-programs/notes/Main.tsx)";

test("a program takes every edit kind: remove, move, hide, a setting and a signal's start value, each checked and saved on the program's head", async () => {
  const program = (more: Parameters<typeof elementEditHarness>[0]) =>
    elementEditHarness({ files: PROGRAM_FILES, program: true, ...more });
  /** The one save went to the program at its head. */
  const onProgram = (h: Awaited<ReturnType<typeof elementEditHarness>>) => {
    expect(h.mutate).toHaveBeenCalledTimes(1);
    const [target, request] = h.mutate.mock.calls[0]!;
    expect([target, request.basis]).toEqual([PROGRAM.target, PROGRAM.basis]);
  };
  const removed = await program({
    changes: ["remove"],
    message: "remove the heading",
    picks: { "edit-target": /JSX element <h1> /u },
  });
  expect(await removed.run()).toMatchObject({
    next: { kind: "done" },
    summary: `Changed "Notes" <h1> ${IN_MAIN}: removed`,
  });
  const removal = { operations: [{ kind: "jsx.remove", target: removed.handle("<h1") }] };
  expect([removed.checks, removed.edits()]).toEqual([[removal], [["nf-edit", removal, undefined]]]);
  onProgram(removed);

  const moved = await program({
    changes: ["move"],
    message: "move the add button into the side section",
    picks: {
      "edit-target": /JSX element <button> /u,
      "edit-move-position": "elsewhere",
      "edit-move-into": /^JSX element <section> /u,
      "edit-move-at": "last",
    },
  });
  expect(await moved.run()).toMatchObject({
    next: { kind: "done" },
    summary: `Changed "Add" <button> ${IN_MAIN}: moved into "Side" <section> ${IN_MAIN}, at its end. ${FRESH}`,
  });
  onProgram(moved);

  const hidden = await program({
    changes: ["visibility"],
    message: "hide the export button",
    picks: { "edit-target": valueAt("<Button>", ">Export<"), "edit-visibility-way": "hide" },
  });
  expect(await hidden.run()).toMatchObject({
    next: { kind: "done" },
    summary: `Changed "Export" <Button> ${IN_MAIN}: hide (class hidden)`,
  });
  onProgram(hidden);

  const set = await program({
    changes: ["prop"],
    message: "set it to 5",
    picks: {
      "edit-target": valueAt("<input>", "min="),
      "edit-prop-number": "n0",
      "edit-prop-value": /^min = 5/u,
    },
  });
  expect(await set.run()).toMatchObject({
    next: { kind: "done" },
    summary: `Changed <input> ${IN_MAIN}: min: 5`,
  });
  onProgram(set);

  // The interpreter runs the program: the signal resets to its new start value.
  const value = await program({
    values: true,
    changes: [],
    message: "start the counter at 5",
    picks: { "edit-target": COUNTER, "edit-decl-value": /^The number 5$/u },
  });
  expect(await value.run()).toMatchObject({
    next: { kind: "done" },
    summary: `Changed the start value of count, setCount ${IN_MAIN} from 0 to 5. The signal resets to the new value.`,
  });
  const replace = replacing(value.valueFacts("const [count").literal, "5");
  expect([value.checks, value.edits()]).toEqual([[replace], [["nf-edit", replace, undefined]]]);
  onProgram(value);
});

// Shapes whose hiddenness or classes the source does not tell, a hidden={false} and an md:hidden
// that hide still writes over, and an element a component used twice renders.
const HIDE_FILES = [
  {
    path: "src/app.tsx",
    source: `import { Button } from "karst/catalog";
const extra = {};
const off = false;
function Field() { return <input min={1} />; }
export function App() {
  return <main>
    <div hidden {...extra}>Spread</div>
    <div style="color: red">Styled</div>
    <Button as="a">Linked</Button>
    <div class={off ? "a" : "b"}>Computed</div>
    <div classList={{ on: off }}>Listed</div>
    <div hidden={off}>Conditional</div>
    <div hidden={false}>Shown</div>
    <div class="md:hidden">Narrow</div>
    <Field /><Field />
  </main>;
}
`,
  },
];

test("an edit of a program with a dirty working draft refuses KST_WORKING_DRAFT_PENDING before any question and leaves the draft", async () => {
  const h = await elementEditHarness({
    files: PROGRAM_FILES,
    program: true,
    message: "rename the heading to Pending",
    picks: { "edit-target": /JSX element <h1> /u },
  });
  (h.observed.draft as { dirty: boolean }).dirty = true;
  const before = structuredClone({ draft: h.observed.draft, files: h.observed.files });
  expect((await h.run()).next).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_WORKING_DRAFT_PENDING",
      repair: {
        id: "settle-working-draft",
        params: { tool: "application_write" },
      },
    },
  });
  expect(h.mutate).not.toHaveBeenCalled();
  expect({ draft: h.observed.draft, files: h.observed.files }).toEqual(before);
  expect(h.observed.basis).toEqual(PROGRAM.basis);
});

test("hide refuses a spread after hidden, an inline style, a polymorphic as, a computed class, classList and a computed hidden; hidden={false} and md:hidden take the flag; a shared definition asks all", async () => {
  for (const [words, detail] of [
    ["Spread", "a spread after its hidden may set it again"],
    ["Styled", "it has an inline style, which may set its colors and sizes and cannot be read"],
    [
      "Linked",
      "it renders Button as another element or component, so its classes may land elsewhere",
    ],
    ["Computed", "its class is computed, not written as one literal text"],
    ["Listed", "it also sets classes through classList, which cannot be read from its source"],
    [
      "Conditional",
      "its hidden is computed, so whether it is hidden cannot be read from its source",
    ],
  ] as const) {
    const h = await visibilityHarness(
      "hide",
      new RegExp(`JSX element <(?:div|Button)> [^\\n]*\\n?[^\\n]*>${words}<`, "u"),
      { files: HIDE_FILES, message: `hide the ${words} part` },
    );
    expect((await h.run()).next, words).toMatchObject(
      leaves(
        "unsupported-target",
        `"${words}" <${words === "Linked" ? "Button" : "div"}> in App (src/app.tsx): ${detail}; nothing was saved`,
      ),
    );
    expect([h.checks, h.mutate.mock.calls], words).toEqual([[], []]);
  }
  for (const words of ["Shown", "Narrow"]) {
    const h = await visibilityHarness("hide", valueAt("<div>", `>${words}<`), {
      files: HIDE_FILES,
      message: `hide the ${words} part`,
    });
    expect(await h.run(), words).toMatchObject({
      next: { kind: "done" },
      summary: `Changed "${words}" <div> in App (src/app.tsx): hide (hidden attribute)`,
    });
    expect(h.edits(), words).toEqual([
      [
        "nf-edit",
        {
          operations: [
            {
              kind: "jsx.property.set",
              target: h.handle(
                words === "Shown" ? "<div hidden={false}" : '<div class="md:hidden"',
              ),
              name: "hidden",
              valueExpression: "true",
            },
          ],
        },
        undefined,
      ],
    ]);
  }
  // Field renders its <input> at both uses: hide and a setting there change every use on the user's answer.
  for (const [script, line] of [
    [
      {
        changes: ["visibility"],
        message: "hide the field",
        picks: { "edit-visibility-way": "hide" },
      },
      "hide (hidden attribute)",
    ],
    [
      {
        changes: ["prop"],
        message: "set it to 5",
        picks: { "edit-prop-number": "n0", "edit-prop-value": /^min = 5/u },
      },
      "min: 5",
    ],
  ] as const) {
    const h = await elementEditHarness({
      files: HIDE_FILES,
      ...script,
      picks: { "edit-target": /JSX element <input> /u, ...script.picks },
    } as Parameters<typeof elementEditHarness>[0]);
    const asked = await h.run();
    expect(asked.pending!.question, line).toBe(
      `The element <input> in Field (src/app.tsx) appears in more than one place. This change (${line}) applies to every place it appears. Change all, or leave it?`,
    );
    expect((await h.answer(asked, { option: "all" })).next, line).toEqual({ kind: "done" });
    expect((h.edits()[0]![1] as SourceTargetNfEditV1).scope, line).toBe("all");
  }
});

test("a structural and a property edit of two things are one change set, checked together and saved once; a basis that moves before the save saves nothing", async () => {
  const TITLE = /The thing: the element "Recent" <h2> /u;
  const SAVE_BUTTON = /The thing: the element "Save" <Button> /u;
  const mixed = (more: Parameters<typeof elementEditHarness>[0] = {}) =>
    severalHarness(
      [
        [TITLE, 1],
        [SAVE_BUTTON, 1],
      ],
      "two",
      {
        files: STYLED_FILES,
        message: "remove the Recent heading and make the Save button's text red",
        changes: [],
        about: [
          { thing: TITLE, changes: { remove: 1 } },
          { thing: SAVE_BUTTON, changes: { color: 1 } },
        ],
        picks: RECOLOR,
        ...more,
      },
    );
  const h = await mixed();
  const outcome = await h.run();
  expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
  expect(outcome.summary).toBe(
    'Changed "Save" <Button> in App (src/app.tsx): text color: red, mid (class text-red-500); "Recent" <h2> in App (src/app.tsx): removed',
  );
  const entries = [
    {
      kind: "nf-edit",
      nfEdit: { operations: [property(h.handle("<Button>Save"), "class", "text-red-500")] },
    },
    { kind: "nf-edit", nfEdit: { operations: [{ kind: "jsx.remove", target: h.handle("<h2") }] } },
  ];
  expect(h.checks).toEqual([{ batch: entries }]);
  expect(h.sets()).toEqual([entries]);
  // The check passed, then the head moved: the host refuses the set with KST_SOURCE_TARGET_STALE, which is the turn's, and nothing is saved.
  const stale = {
    code: "KST_SOURCE_TARGET_STALE",
    fault: "user" as const,
    message: "KST_SOURCE_TARGET_STALE: the project basis moved",
    repair: { id: "reread-source-basis", params: { reason: "expected-hash" } },
  };
  const moved = await mixed({
    result: () =>
      ({
        status: "refused",
        savedBasis: undefined,
        diagnostics: [stale],
      }) as unknown as Partial<SourceTargetResultV1>,
  });
  expect((await moved.run({ route: "classifier-then-agent" })).next).toEqual({
    kind: "refused",
    diagnostic: stale,
  });
  expect(moved.sets()).toEqual([entries]);
});

test("no slot covers this hands a template instance's change to Pi naming the instance, clean or diverged, before any repair question", async () => {
  for (const integrity of ["clean", "diverged"] as const)
    for (const route of ["classifier-then-agent", "classifier-only"] as const) {
      const h = await assemblyEditHarness(() => undefined, /^No slot covers this/u, integrity);
      const outcome = await h.controller.run({ ...input, message: h.message, route });
      const detail =
        "no slot of template instance ContactsPage (library:CollectionPage) in src/Contacts.tsx (i:main) makes the change the request asks for; nothing was saved";
      if (route === "classifier-only")
        expect(outcome.next, integrity).toMatchObject({
          kind: "refused",
          diagnostic: {
            code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
            message: expect.stringContaining(detail),
            repair: { params: { reason: "no-covering-slot" } },
          },
        });
      else
        expect(outcome.next, integrity).toMatchObject({
          kind: "handoff",
          prompt: expect.stringContaining(detail),
        });
      expect(outcome.pending, integrity).toBeUndefined();
      expect(h.mutate, integrity).not.toHaveBeenCalled();
      // The slot question closes with the option; a diverged instance offers no assembly parameter.
      const slot = h.questions.find(([id]) => id === "edit-slot")![1].criteria!;
      expect(Object.keys(slot), integrity).toEqual(
        integrity === "clean" ? ["s0", "p0", "none"] : ["s0", "none"],
      );
    }
});

// ---------------------------------------------------------------------------------------------
// Adding fields to an existing collection: the
// collection as a candidate and a target, the count, the prefill, the preflight, the review, the
// user's two steps per collection (the rows form and the places step) and the save.

/** A collection as the catalog reads it: `name` and `email`, declared in ordinary source, shown nowhere. */
const collectionRow = (name: string, more: Partial<CollectionV1> = {}): CollectionV1 => ({
  name,
  declaration: { path: `src/${name}.ts`, index: 0, name },
  fields: [
    { name: "name", descriptor: { type: "text", required: true } },
    { name: "email", descriptor: { type: "text", required: false } },
  ],
  owner: { kind: "source" },
  places: [],
  ...more,
});
/** The stored list columns of a page: a place that can be offered. */
const columnsOf = (
  instance: string,
  name: string,
  more: Partial<CollectionSlotPlaceV1> = {},
): CollectionSlotPlaceV1 => ({
  class: "stored",
  instance,
  address: "columns",
  node: "root",
  slot: "columns",
  source: "row-keys",
  template: "library:CollectionPage",
  entries: ["name", "email"],
  module: `src/${name}.tsx`,
  name,
  route: "contacts",
  ...more,
});
const CONTACTS_PAGE = { id: "i:main", name: "ContactsPage" };
const CUSTOMERS = collectionRow("customers", { places: [columnsOf("i:main", "ContactsPage")] });
const CUSTOMERS_LABEL = "fields of collection customers";
const CUSTOMERS_THING = "the collection customers, which has the fields name, email";
const PAGE_LABEL = "ContactsPage (library:CollectionPage) in src/ContactsPage.tsx";
const FORMS_FOLLOW =
  "The user sets each field's kind, values, whether it is required and its default, and the places that show the fields, in forms that follow.";
const ADD_PHONE = "add phone and a birthday date to customers";
/** The classifier's answer to one question: a Noul's probability of yes, or a Choice's pick. The first rule whose pattern matches the question's id or instructions answers it. */
type FieldsRule = readonly [RegExp, number | ScriptedPick];
/** The classifier finds the fields `phone` (text) and `birthday` (date) in `ADD_PHONE`. */
const PHONE_AND_BIRTHDAY: readonly FieldsRule[] = [
  [/field called "(?:phone|birthday)"/u, 1],
  [/"phone" \(phone\): which kind/u, "text"],
  [/"birthday" \(birthday\): which kind/u, "date"],
];
/** The classifier says the request changes more than one thing: the candidates matching `yes`, and `count` of them. */
const namedThings = (count: string, ...yes: readonly RegExp[]): readonly FieldsRule[] => [
  [/^edit-several$/u, 1],
  [/^edit-count$/u, count],
  ...yes.map((pattern) => [pattern, 1] as const),
];
const COLLECTION_YES = /^edit-candidate-col0$/u;
const PAGE_YES = /^edit-candidate-i:main$/u;

/** What each place does with new fields, as the per-place read answers. */
type PlaceVerdicts = Extract<CollectionFieldPlacesResultV1, { readonly kind: "places" }>["places"];
/**
 * The scripted per-place read: a stored list takes its entries and the new names, a default list
 * the columns it shows and the new names, an `assembly` or `shows` place follows, a `derived` place
 * derives, and the rest cannot.
 */
const verdictsOf = (
  collection: CollectionV1,
  fields: readonly { readonly name: string }[],
): PlaceVerdicts =>
  collection.places.map((place) => {
    const names = fields.map((field) => field.name);
    if (place.class === "hand-written" || place.class === "blocked" || place.class === "borrowed")
      return { place, verdict: "cannot", reason: place.class };
    if (place.class === "derived") return { place, verdict: "derives" };
    if (place.class === "stored")
      return {
        place,
        verdict: "takes",
        value: [...(place.entries as readonly JsonValue[]), ...names],
      };
    return place.class === "default-list"
      ? { place, verdict: "takes", value: [...(place.shown ?? []), ...names] }
      : { place, verdict: "follows" };
  });

/**
 * A project with collections over a scripted host and catalog. `pages` are its template instances,
 * each a `CollectionPage` unless it names an `item`, with the slots `titleField` and `columns`
 * and the recorded `fills` it names (else its title field alone); one with `assembly` is part
 * `main` of that CRUD assembly. `owned` are the declarations the template instances own.
 * `places` is the per-place read (else `verdictsOf`), and `result` a save's result (else saved).
 * `rules` are read at each request, so a case may add one between turns. Unscripted Nouls answer
 * no; unscripted Choices take `edit`, `nothing`, `missing`, `none`, or the first option.
 */
async function fieldsHarness(
  options: {
    readonly message?: string;
    readonly collections?: readonly CollectionV1[];
    readonly rules?: readonly FieldsRule[];
    readonly pages?: readonly {
      readonly id: string;
      readonly name: string;
      readonly item?: string;
      readonly assembly?: string;
      readonly fills?: Record<string, JsonValue>;
    }[];
    readonly owned?: readonly CatalogOwnedDeclarationV1[];
    readonly target?: ClassifierTurnInput["target"];
    readonly places?: (
      collection: CollectionV1,
      fields: readonly NfCollectionFieldV1[],
    ) => CollectionFieldPlacesResultV1;
    readonly result?: (
      request: Parameters<SourceTargetToolHostV1["mutate"]>[1],
      call: number,
    ) => Partial<SourceTargetResultV1> | undefined;
    /** The basis an instance read reports (else the observed one). */
    readonly readBasis?: typeof basis;
  } = {},
) {
  const h = await harness();
  const version = `v:${"a".repeat(32)}` as const;
  const status = { integrity: "clean", item: "resolved", upgrade: "none" };
  const listed = (options.pages ?? []).map(({ fills: _fills, ...page }) => ({
    id: page.id,
    item: page.item ?? "library:CollectionPage",
    name: page.name,
    path: `src/${page.name}.tsx`,
    status,
    assembly: page.assembly === undefined ? undefined : { id: page.assembly, part: "main" },
  }));
  const at = { basis, draftBasis: basis, draft: h.observed.draft };
  const saved = {
    revision: 1 as const,
    target,
    basis,
    savedBasis: basis,
    status: "saved" as const,
    draft: h.observed.draft,
    diagnostics: [],
  };
  const mutate = vi.fn<SourceTargetToolHostV1["mutate"]>(
    async (_, request): Promise<SourceTargetResultV1> => ({
      ...saved,
      ...(request.instanceId === undefined ? {} : { instance: request.instanceId }),
      ...options.result?.(request, mutate.mock.calls.length),
    }),
  );
  const reads = vi.fn();
  const host: SourceTargetToolHostV1 = {
    observe: async () => h.observed,
    mutate,
    recover: async () => null,
    instances: async (_, request) => {
      if (request.query.kind === "list")
        return { ...at, result: { kind: "listed", instances: listed } as never };
      const {
        id,
        item,
        assembly: part,
        ...root
      } = listed.find((row) => request.query.kind === "read" && row.id === request.query.id)!;
      reads(id);
      const fills = options.pages!.find((page) => page.id === id)!.fills ?? {
        titleField: { kind: "field-path", path: ["name"] },
      };
      return {
        ...at,
        ...(options.readBasis === undefined ? {} : { basis: options.readBasis }),
        result: {
          kind: "read",
          instance: {
            record: { id, item, version, seal: `b3:${"b".repeat(32)}`, fills },
            root: { name: root.name, path: root.path },
            members: [{ key: "root", use: 0, name: root.name, path: root.path }],
            status,
            assembly: part,
          },
        } as never,
      };
    },
    assemblies: async (_, request) => ({
      ...at,
      result: {
        kind: "assembly",
        assembly: {
          id: request.query.kind === "assembly-read" ? request.query.id : "",
          path: "src/Contacts.assembly.ts",
          blueprint: { name: "CRUD", version },
          params: { collection: "customers", titleField: "name" },
          integrity: "clean",
          upgrade: "none",
          parts: Object.fromEntries(
            listed.map((row) => [
              row.assembly?.part ?? row.id,
              { state: "present", instance: row.id },
            ]),
          ),
          borrowed: {},
        },
      } as never,
    }),
  };
  const candidates = [
    { value: "name", type: "string" },
    { value: "email", type: "string" },
  ];
  const slot = (id: string, doc: string): ClassifierCatalogSlot => ({
    id,
    kind: "field-path",
    required: true,
    type: null,
    dependsOn: [],
    doc,
    candidates,
  });
  const collections = vi.fn(async () => options.collections ?? [CUSTOMERS]);
  const places = vi.fn(
    async (
      collection: CollectionV1,
      fields: Parameters<NonNullable<typeof options.places>>[1],
    ): Promise<CollectionFieldPlacesResultV1> =>
      options.places?.(collection, fields) ?? {
        kind: "places",
        places: verdictsOf(collection, fields),
        derived: [],
      },
  );
  const catalog = async () => ({
    list: async () => [
      {
        template: { library: "CollectionPage" },
        description: "A list page",
        slots: [
          { id: "titleField", kind: "field-path", required: true },
          { id: "columns", kind: "field-path", required: true },
        ],
      },
    ],
    read: async (): Promise<readonly ClassifierCatalogSlot[]> => [
      slot("titleField", "The title field."),
      slot("columns", "The columns."),
    ],
    expressionSlot: async () => undefined,
    readBlueprint: async () => ({
      params: [
        {
          name: "collection",
          kind: "collection" as const,
          candidates: [{ value: "customers" }],
        },
        {
          name: "titleField",
          kind: "field" as const,
          of: "collection",
          doc: "The field shown as each record's title.",
          candidates,
        },
      ],
      parts: [{ part: "main", template: "CollectionPage", placement: "route" as const }],
      templates: ["CollectionPage"],
    }),
    collections,
    collectionFieldPlaces: places,
    ...(options.owned === undefined ? {} : { ownedDeclarations: async () => options.owned! }),
  });
  const requests: Record<
    string,
    {
      readonly type: string;
      readonly instructions: string;
      readonly criteria?: Record<string, string>;
    }
  >[] = [];
  const states: Record<string, unknown>[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    const body = JSON.parse(init!.body as string);
    requests.push(body.questions);
    states.push(body.state);
    const answers = Object.fromEntries(
      Object.entries(body.questions as (typeof requests)[number]).map(([id, question]) => {
        const rule = options.rules?.find(
          ([pattern]) => pattern.test(id) || pattern.test(question.instructions),
        )?.[1];
        if (question.type === "noul")
          return [id, { type: "noul", noul: typeof rule === "number" ? rule : 0 }];
        const criteria = question.criteria!;
        const keys = Object.keys(criteria);
        const keyOf = (pick: string | RegExp): string => {
          const key =
            typeof pick === "string"
              ? pick
              : keys.find((candidate) => pick.test(criteria[candidate]!));
          if (key === undefined || !keys.includes(key))
            throw new Error(
              `scripted classifier: no option ${String(pick)} of ${id} in ${JSON.stringify(criteria)}`,
            );
          return key;
        };
        const pick =
          rule !== undefined && typeof rule !== "number"
            ? rule
            : "edit" in criteria && "new" in criteria
              ? "edit"
              : "nothing" in criteria
                ? "nothing"
                : "missing" in criteria
                  ? "missing"
                  : "none" in criteria
                    ? "none"
                    : keys[0]!;
        const tied =
          typeof pick === "object" && "tie" in pick
            ? pick.tie.map(keyOf)
            : [keyOf(pick as string | RegExp)];
        const rest = keys.filter((key) => !tied.includes(key));
        const share =
          tied.length === 1 ? 1 : rest.length === 0 ? 1 / tied.length : 0.9 / tied.length;
        return [
          id,
          {
            type: "choice",
            choice: tied[0],
            confidence: share,
            probabilities: Object.fromEntries(
              keys.map((key) => [
                key,
                tied.includes(key) ? share : (1 - share * tied.length) / rest.length,
              ]),
            ),
          },
        ];
      }),
    );
    return new Response(
      JSON.stringify({
        model: "jev-1.13.0",
        answers,
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
      { status: 200 },
    );
  });
  const controller = createClassifierController({
    catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
    host: () => classifierHost(host),
    catalog,
    spellCheck: async () => false,
    client: createClassifierClient({
      selection: apiKeySelection("test"),
      fetch,
      egressAvailable: true,
    }),
  });
  const message = options.message ?? ADD_PHONE;
  const run = (extra: Partial<ClassifierTurnInput> = {}) =>
    controller.run({
      ...input,
      message,
      ...(options.target === undefined ? {} : { target: options.target }),
      ...extra,
    });
  const answer = (
    asked: ClassifierTurnOutcome,
    reply: ClassifierAnswerV1,
    extra: Partial<ClassifierTurnInput> = {},
  ) =>
    controller.run({
      ...input,
      message: "answered",
      pending: { turnId: "classifier_fields", request: message, pending: asked.pending! },
      answer: { turnId: "classifier_fields", answer: reply },
      ...extra,
    });
  /** A typed reply to the open question. */
  const reply = (asked: ClassifierTurnOutcome, text: string) =>
    controller.run({
      ...input,
      message: text,
      pending: { turnId: "classifier_fields", request: message, pending: asked.pending! },
    });
  /** The ids of every question sent, one array per classifier request. */
  const sent = () => requests.map((questions) => Object.keys(questions));
  /** The one question sent under `id`, or the first whose instructions match. */
  const asked = (id: string | RegExp) => {
    const found = requests
      .flatMap((questions) => Object.entries(questions))
      .find(([key, question]) =>
        typeof id === "string" ? key === id : id.test(question.instructions),
      );
    if (found === undefined) throw new Error(`no question ${String(id)} was sent`);
    return found[1];
  };
  /** Every save submitted: its operation and what it carries. */
  const saves = () =>
    mutate.mock.calls.map(([, request]) =>
      request.operation === "application-write"
        ? { operation: request.operation, entries: request.applicationWrite?.operations }
        : request.operation === "nf-edit"
          ? { operation: request.operation, nfEdit: request.nfEdit }
          : {
              operation: request.operation,
              id: request.instanceId ?? request.assemblyId,
              ...request.catalogChanges,
            },
    );
  /**
   * Answers the open form as it was opened and every form after it the same way (a confirmation
   * is approved), up to the first outcome that asks no form of a collection.
   */
  const through = async (first?: ClassifierTurnOutcome): Promise<ClassifierTurnOutcome> => {
    let outcome = first ?? (await run());
    while (
      (outcome.pending?.state as { kind?: string } | undefined)?.kind === "collection-fields"
    ) {
      const form = outcome.pending!.form;
      outcome = await answer(
        outcome,
        form.kind === "input" ? { value: form.values } : { confirm: true },
      );
    }
    return outcome;
  };
  return {
    controller,
    mutate,
    collections,
    places,
    reads,
    requests,
    states,
    message,
    observed: h.observed,
    run,
    answer,
    reply,
    sent,
    asked,
    saves,
    through,
  };
}
/** The rows an open rows form holds. */
const rowsOf = (asked: ClassifierTurnOutcome): JsonValue[] => {
  const form = asked.pending!.form;
  if (form.kind !== "input" || form.step !== "rows")
    throw new Error(`not a rows form: ${asked.summary}`);
  return (form.values as { fields: JsonValue[] }).fields;
};
/** An open places form's switches: its keys, their labels and the ones switched on. */
const placesOf = (asked: ClassifierTurnOutcome) => {
  const form = asked.pending!.form;
  if (form.kind !== "input" || form.step !== "places")
    throw new Error(`not a places form: ${asked.summary}`);
  return {
    keys: form.definition.nodes[1]!.options,
    labels: form.optionLabels.map((row) => row.label),
    on: (form.values as { places: string[] }).places,
  };
};
/** The text a places step shows: the form's question, or the confirmation's summary. */
const placesText = (asked: ClassifierTurnOutcome): string =>
  asked.pending!.form.kind === "confirm" ? asked.pending!.form.summary : asked.pending!.question;
/** A list value as a place's slot takes it. */
const listOf = (...value: JsonValue[]) => ({ kind: "literal", value });
/** What the review reads of a collection, and the plain change everything else carries. */
const fieldsLine = (collection: string, ...fields: readonly string[]) =>
  `${collection}: adds the fields ${fields.join(", ")}. ${FORMS_FOLLOW}`;
const fieldsSaid = (collection: string, ...fields: readonly string[]) =>
  `${collection}: adds the fields ${fields.join(", ")}`;
/** The ids of the prefill questions of the collection under `key`. */
const prefillIds = (h: { sent(): string[][] }, key = "col0") =>
  h
    .sent()
    .flat()
    .filter((id) => id.startsWith(`${key}-fields-`));

const PICK_CUSTOMERS: FieldsRule = [/^edit-target$/u, /^Add fields to the collection customers/u];
const ROWS_ASKED = "Asked: the fields to add to collection customers";
/** The rows form of `ADD_PHONE` as the classifier's reading opens it, and its fields as the collection's write takes them. */
const PHONE_ROWS = [
  { name: "phone", kind: "text" },
  { name: "birthday", kind: "date" },
];
const PHONE = { name: "phone", type: "text" };
const BIRTHDAY = { name: "birthday", type: "date" };
/** The write of a collection declared in ordinary source. */
const addFields = (collection: string, ...fields: readonly JsonValue[]) => ({
  kind: "nf-edit",
  nfEdit: {
    operations: [
      {
        kind: "collection.field.add",
        module: { kind: "module", path: `src/${collection}.ts` },
        collection,
        fields,
      },
    ],
  },
});
const stale = (changed: string) => ({
  kind: "refused",
  diagnostic: { code: "KST_CLASSIFIER_QUESTION_STALE", repair: { params: { changed } } },
});
const fault = (detail: string) => ({
  kind: "refused",
  diagnostic: {
    code: "KST_CLASSIFIER_CONTROLLER_FAILED",
    message: expect.stringContaining(detail),
    repair: { params: { reason: "unexpected-result" } },
  },
});
/** A page's edit form: a stored list one level down. */
const editFormOf = (
  instance: string,
  name: string,
  more: Partial<CollectionSlotPlaceV1> = {},
): CollectionSlotPlaceV1 =>
  columnsOf(instance, name, {
    address: "list/rowActions[1]/fields",
    node: "c:edit",
    slot: "fields",
    source: "edit-fields",
    template: "library:EditRecordAction",
    ...more,
  });

test("a collection is the first option of the target question; picked there it runs the set path alone, is read by the classifier and reviewed, and then its rows form is asked", async () => {
  for (const route of ["classifier-only", "classifier-then-agent"] as const) {
    const h = await fieldsHarness({
      pages: [CONTACTS_PAGE],
      rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
    });
    const outcome = await h.run({ route });
    const target = h.asked("edit-target");
    expect(target.criteria).toEqual({
      col0: `Add fields to ${CUSTOMERS_THING}`,
      "i:main": PAGE_LABEL,
      none: "None of these: the request asks to change something that is not listed",
    });
    // One prefill request for the collection, then the one review of the set path, which also asks for a change the request did not ask for.
    expect(h.sent().slice(3)).toEqual([prefillIds(h), REVIEW_SET_IDS]);
    expect(prefillIds(h).length).toBeGreaterThan(0);
    // What the review reads is one line of what the classifier read.
    expect(h.states.at(-1)).toMatchObject({
      built: [fieldsLine("customers", "phone", "birthday")],
      review_round: 1,
    });
    expect(traceOf(outcome).selected).toEqual([CUSTOMERS_LABEL]);
    // The sentence about the forms reaches only that review: the trace carries the plain change.
    expect(traceOf(outcome).interpretations).toEqual([
      fieldsSaid("customers", "phone", "birthday"),
    ]);
    expect(() => ownHelmClassifierTraceV1(JSON.parse(JSON.stringify(outcome.trace)))).not.toThrow();
    // After the review the user is asked the collection's rows form, on either route.
    expect([outcome.next, outcome.summary]).toEqual([{ kind: "pending" }, ROWS_ASKED]);
    expect(() =>
      ownHelmClassifierPendingV2(JSON.parse(JSON.stringify(outcome.pending))),
    ).not.toThrow();
    expect(h.places).not.toHaveBeenCalled();
    expect(h.mutate).not.toHaveBeenCalled();
  }
});

const TITLE_AND_PHONE = 'make the title say "Hello" and add a phone field to customers';
test("an element target with a field phrase still leaves the classifier by its leftover check; a collection target reads neither leftover check and is checked by the review", async () => {
  // The element is the target: the edit round's leftover check names the field phrase.
  const element = await elementEditHarness({
    message: TITLE_AND_PHONE,
    collections: [collectionRow("customers")],
    picks: { "edit-target": /JSX element <h1> /u, "edit-leftover": /^phone field$/u },
  });
  const left = await element.run();
  expect(left.next, left.summary).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
      message: expect.stringContaining(
        "none of the changes classifier can make to an element does this part; nothing was saved",
      ),
      repair: { params: { reason: "leftover", part: "phone field" } },
    },
  });
  expect(
    element
      .sent()
      .flat()
      .some((id) => id.startsWith("col0-")),
  ).toBe(false);
  // The collection is the target: round 1's leftover (q2) and the edit round's both name a part, and neither ends the request.
  const picked = {
    "edit-target": /^Add fields to the collection customers/u,
    q2: /^phone field$/u,
    "edit-leftover": /^phone field$/u,
  } as const;
  const collection = await elementEditHarness({
    message: TITLE_AND_PHONE,
    collections: [collectionRow("customers")],
    picks: picked,
    said: [[/field called "phone"/u, 1]],
  });
  const reviewed = await collection.run();
  expect(collection.states.at(-1)).toMatchObject({ built: [fieldsLine("customers", "phone")] });
  expect([reviewed.next, reviewed.summary]).toEqual([{ kind: "pending" }, ROWS_ASKED]);
  // Its leftover check is the review: the title's part is not adding these fields, so the request leaves the classifier before any form.
  for (const route of ["classifier-only", "classifier-then-agent"] as const) {
    const other = await elementEditHarness({
      message: TITLE_AND_PHONE,
      collections: [collectionRow("customers")],
      said: [[/field called "phone"/u, 1]],
      picks: { ...picked, "review1-leftover": /^title$/u },
    });
    const outcome = await other.run({ route });
    const detail =
      "the proposed set of changes does not cover the whole request; nothing was saved";
    if (route === "classifier-only")
      expect(outcome.next, outcome.summary).toMatchObject(leaves("leftover", detail));
    else {
      // The handoff carries the plain change, without the review's sentence about the forms.
      expect(outcome.next, outcome.summary).toMatchObject({
        kind: "handoff",
        prompt: expect.stringContaining(fieldsSaid("customers", "phone")),
      });
      expect((outcome.next as { prompt: string }).prompt).not.toContain("forms that follow");
    }
    expect(traceOf(outcome).interpretations).toEqual([fieldsSaid("customers", "phone")]);
    expect(outcome.pending).toBeUndefined();
    expect(other.mutate).not.toHaveBeenCalled();
  }
});

test("a Collection template instance alone is an instance target for its other settings; a project without collections and a program target list none", async () => {
  const instance = { id: "i:col", name: "Customers", item: "library:Collection" };
  const owned = [{ instance: "i:col", path: "src/customers.ts", name: "Customers", index: 0 }];
  const h = await fieldsHarness({
    message: "show each customer's email as its title",
    pages: [instance],
    owned,
    rules: [
      [/^edit-target$/u, /^Customers \(library:Collection\)/u],
      [/^edit-slot$/u, /^titleField \(/u],
      [/edit-value/u, /email/u],
    ],
  });
  const outcome = await h.run();
  // The instance that owns the collection's declaration says what it is for; the collection is listed before it.
  expect(Object.entries(h.asked("edit-target").criteria!).slice(0, 2)).toEqual([
    ["col0", `Add fields to ${CUSTOMERS_THING}`],
    [
      "i:col",
      "Customers (library:Collection) in src/Customers.tsx: its settings other than its fields",
    ],
  ]);
  // Alone it is asked every slot, and saved as its own update.
  expect(Object.keys(h.asked("edit-slot").criteria!)).toEqual(["s0", "s1", "none"]);
  expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
  expect(h.mutate.mock.calls.map(([, request]) => [request.operation, request.instanceId])).toEqual(
    [["catalog-instance-update", "i:col"]],
  );
  expect(prefillIds(h)).toEqual([]);
  // Its candidate question says the same.
  const several = await fieldsHarness({ pages: [instance], owned, rules: namedThings("more") });
  await several.run();
  expect(several.asked("edit-candidate-i:col").instructions).toContain(
    "The thing: the template instance Customers (library:Collection) in src/Customers.tsx: its settings other than its fields",
  );
  expect(several.asked("edit-candidate-col0").instructions).toContain(CUSTOMERS_THING);

  // No collection, no template instance and no element: nothing to change. One collection alone is something to change.
  const empty = await fieldsHarness({ collections: [] });
  expect((await empty.run()).next).toMatchObject(
    leaves(
      "no-target",
      "the request names no collection, no template instance and no element of this program that the classifier can change; nothing was saved",
    ),
  );
  expect(empty.sent().flat()).not.toContain("edit-several");
  const alone = await fieldsHarness({ collections: [collectionRow("customers")] });
  await alone.run();
  expect(Object.keys(alone.asked("edit-target").criteria!)).toEqual(["col0", "none"]);
  // A program owns no collection: the catalog is not asked for any.
  const program = await fieldsHarness({ target: { kind: "program", programId: "notes" } });
  expect((await program.run()).next).toMatchObject(
    leaves("no-target", "the request names no collection, no template instance and no element"),
  );
  expect(program.collections).not.toHaveBeenCalled();
});

test("the count is read with a page folded into its collection first, and as given second", () => {
  const row = (key: string, answer: "yes" | "no" | "tie", ...shows: string[]) => ({
    key,
    answer,
    yes: ANSWERED[answer],
    within: [],
    shows,
  });
  // Folded, one thing is the count: the collection alone.
  expect(readEditTargets(1, [row("col0", "yes"), row("page", "yes", "col0")])).toEqual({
    kind: "targets",
    targets: ["col0"],
  });
  // Folded is one, not two; as given is two: both are targets.
  expect(readEditTargets(2, [row("col0", "yes"), row("page", "yes", "col0")])).toEqual({
    kind: "targets",
    targets: ["col0", "page"],
  });
  // Neither agrees: the user is asked about the answers as given.
  expect(readEditTargets(3, [row("col0", "yes"), row("page", "yes", "col0")])).toEqual({
    kind: "ask",
    offered: ["col0", "page"],
    on: ["col0", "page"],
  });
  // A collection answered no, or unsure, folds nothing.
  expect(
    readEditTargets(2, [
      row("col0", "no"),
      row("page", "yes", "col0"),
      row("other", "yes", "col0"),
    ]),
  ).toEqual({ kind: "targets", targets: ["page", "other"] });
  expect(readEditTargets(1, [row("col0", "tie"), row("page", "yes", "col0")])).toEqual({
    kind: "ask",
    offered: ["col0", "page"],
    on: ["page"],
  });
  // A page answered unsure folds into its collection answered yes.
  expect(readEditTargets(1, [row("col0", "yes"), row("page", "tie", "col0")])).toEqual({
    kind: "targets",
    targets: ["col0"],
  });
  // A page of another collection is not folded.
  expect(readEditTargets(1, [row("col0", "yes"), row("page", "yes", "col1")])).toEqual({
    kind: "ask",
    offered: ["col0", "page"],
    on: ["col0", "page"],
  });
});

test("a collection and its page with a count of one are one target; with a count of two the page is asked its own slots and dropped when it only shows the fields", async () => {
  const one = await fieldsHarness({
    pages: [CONTACTS_PAGE],
    rules: [...namedThings("one", COLLECTION_YES, PAGE_YES), ...PHONE_AND_BIRTHDAY],
  });
  const folded = await one.run();
  // One target, the collection: the page is asked nothing, and the target question is not asked.
  expect(traceOf(folded).selected).toEqual([CUSTOMERS_LABEL]);
  expect(
    one
      .sent()
      .flat()
      .some((id) => id === "edit-target" || id.startsWith("i:main-")),
  ).toBe(false);
  expect([folded.next, folded.summary]).toEqual([{ kind: "pending" }, ROWS_ASKED]);

  // A `Collection` template instance counts with the collection it declares too: one counted beside two yes answers is the collection alone.
  const instance = { id: "i:col", name: "Customers", item: "library:Collection" };
  const declared = await fieldsHarness({
    collections: [collectionRow("customers")],
    pages: [instance],
    owned: [{ instance: "i:col", path: "src/customers.ts", name: "Customers", index: 0 }],
    rules: [
      ...namedThings("one", COLLECTION_YES, /^edit-candidate-i:col$/u),
      ...PHONE_AND_BIRTHDAY,
    ],
  });
  const counted = await declared.run();
  expect(traceOf(counted).selected).toEqual([CUSTOMERS_LABEL]);
  expect(
    declared
      .sent()
      .flat()
      .some((id) => id.startsWith("i:col-")),
  ).toBe(false);
  expect([counted.next, counted.summary]).toEqual([{ kind: "pending" }, ROWS_ASKED]);

  // Two things as counted: the page is a target beside its collection. Its slot question leaves out
  // the collection's place slot (columns, s1) and offers that the page has nothing of its own.
  const two = await fieldsHarness({
    pages: [CONTACTS_PAGE],
    rules: [
      ...namedThings("two", COLLECTION_YES, PAGE_YES),
      ...PHONE_AND_BIRTHDAY,
      [/^i:main-edit-slot$/u, "only-shows"],
    ],
  });
  const dropped = await two.run();
  expect(two.asked("i:main-edit-slot").criteria).toEqual({
    s0: "titleField (CollectionPage): The title field.",
    "only-shows": "nothing of its own: the request names it only as a place to show the new fields",
    none: "No slot covers this: the request asks to change something none of these slots sets",
  });
  // That answer alone drops the page: the collection is the one target left, reviewed on its one line.
  expect(traceOf(dropped).selected).toEqual([CUSTOMERS_LABEL]);
  expect(two.states.at(-1)).toMatchObject({
    built: [fieldsLine("customers", "phone", "birthday")],
  });
  expect([dropped.next, dropped.summary]).toEqual([{ kind: "pending" }, ROWS_ASKED]);

  // "None of these slots" still ends the request: a change no slot covers is not hidden.
  const none = await fieldsHarness({
    pages: [CONTACTS_PAGE],
    rules: [
      ...namedThings("two", COLLECTION_YES, PAGE_YES),
      ...PHONE_AND_BIRTHDAY,
      [/^i:main-edit-slot$/u, "none"],
    ],
  });
  expect((await none.run()).next).toMatchObject(
    leaves(
      "no-covering-slot",
      `no slot of template instance ${PAGE_LABEL} (i:main) makes the change the request asks for; nothing was saved`,
    ),
  );
  expect(none.sent().flat()).not.toContain("review1-leftover");

  // Only a page that shows a chosen collection is offered "nothing of its own": a page beside it that shows none is asked every slot.
  const other = { id: "i:other", name: "OrdersPage" };
  const mixed = await fieldsHarness({
    pages: [CONTACTS_PAGE, other],
    rules: [
      ...namedThings("three", COLLECTION_YES, PAGE_YES, /^edit-candidate-i:other$/u),
      ...PHONE_AND_BIRTHDAY,
      [/^i:main-edit-slot$/u, "only-shows"],
      [/^i:other-edit-slot$/u, "none"],
    ],
  });
  await mixed.run();
  expect(Object.keys(mixed.asked("i:main-edit-slot").criteria!)).toEqual([
    "s0",
    "only-shows",
    "none",
  ]);
  expect(Object.keys(mixed.asked("i:other-edit-slot").criteria!)).toEqual(["s0", "s1", "none"]);
});

/** A page whose recorded fills hold its columns, with a change of its own: its title field becomes `email`. */
const LISTED_PAGE = {
  ...CONTACTS_PAGE,
  fills: { titleField: { kind: "field-path", path: ["name"] }, columns: listOf("name", "email") },
};
const OWN_TITLE: readonly FieldsRule[] = [
  [/^i:main-edit-slot$/u, /^titleField \(/u],
  [/^i:main-edit-value/u, /email/u],
];

test("a collection and a page with a change of its own are two targets reviewed together; the page's place joins the page's own entry", async () => {
  const h = await fieldsHarness({
    pages: [LISTED_PAGE],
    rules: [...namedThings("two", COLLECTION_YES, PAGE_YES), ...PHONE_AND_BIRTHDAY, ...OWN_TITLE],
  });
  const rows = await h.run();
  expect(traceOf(rows).selected).toEqual([CUSTOMERS_LABEL, "i:main"]);
  // The review reads the collection's line beside the page's own change.
  const built = (h.states.at(-1) as { built: string[] }).built;
  expect(built[0]).toBe(fieldsLine("customers", "phone", "birthday"));
  expect(built[1]).toBe(`change ${PAGE_LABEL}`);
  expect(built.slice(2).join("\n")).toContain("email");
  expect([rows.next, rows.summary]).toEqual([{ kind: "pending" }, ROWS_ASKED]);
  expect(rows.pending!.state).toMatchObject({
    kind: "collection-fields",
    step: "rows",
    target: "col0",
    editTargets: ["col0", "i:main"],
  });
  const saved = await h.through(rows);
  expect(saved.next, saved.summary).toEqual({ kind: "done" });
  // One entry per template instance: the page's own slot and its place are written into one copy of
  // its recorded fills, after the collection's write.
  expect(h.saves()).toEqual([
    {
      operation: "application-write",
      entries: [
        addFields("customers", PHONE, BIRTHDAY),
        {
          kind: "instance.update",
          id: "i:main",
          changes: {
            fills: {
              columns: listOf("name", "email", "phone", "birthday"),
              titleField: { kind: "field-path", path: ["email"] },
            },
          },
        },
      ],
    },
  ]);
  expect(saved.summary).toBe(
    `Changed customers: added the fields phone, birthday (the list of ContactsPage: changed); ${PAGE_LABEL}: ${built[2]!.trim()}`,
  );

  // A refusal of the merged entry is read for the target it names, by its submitted index: the
  // page's shared slot is the page's question, whose state keeps the forms' answers, and its answer
  // resubmits the same set with nothing asked again.
  const shared = await fieldsHarness({
    pages: [LISTED_PAGE],
    rules: [...namedThings("two", COLLECTION_YES, PAGE_YES), ...PHONE_AND_BIRTHDAY, ...OWN_TITLE],
    result: (_request, call) =>
      call === 1
        ? refusedEntry("KST_ASSEMBLY_SHARED_PARAM_SLOT", 1, {
            params: ["titleField"],
            parts: ["detail"],
          })
        : undefined,
  });
  const asked = await shared.through();
  expect(asked.pending!.state).toMatchObject({
    kind: "shared-slot",
    target: "i:main",
    editTargets: ["col0", "i:main"],
    editFields: { col0: { collection: "customers", rows: { fields: PHONE_ROWS }, places: ["p0"] } },
  });
  const before = shared.sent().length;
  const resent = await shared.answer(asked, { option: "part" });
  expect(resent.next, resent.summary).toEqual({ kind: "done" });
  expect(shared.sent()).toHaveLength(before);
  const [first, second] = shared.saves() as unknown as {
    entries: { changes?: Record<string, unknown> }[];
  }[];
  expect(second!.entries[0]).toEqual(first!.entries[0]);
  expect(second!.entries[1]!.changes).toEqual({ ...first!.entries[1]!.changes, override: true });

  // Two entries that change one object (KST_BATCH_CONFLICT) leave the classifier, named by every target that put something in them.
  const collided = await fieldsHarness({
    pages: [LISTED_PAGE],
    rules: [...namedThings("two", COLLECTION_YES, PAGE_YES), ...PHONE_AND_BIRTHDAY, ...OWN_TITLE],
    result: () => refusedEntry("KST_BATCH_CONFLICT", 0, { entries: [0, 1], reason: "same-module" }),
  });
  expect((await collided.through()).next).toMatchObject(
    leaves(
      "several-targets",
      `the changes of ${CUSTOMERS_LABEL} and ${PAGE_LABEL} cannot be saved as one change (same-module); nothing was saved`,
    ),
  );
});

test("the user's form can confirm a collection and its page; its one pick of the collection is the collection alone", async () => {
  // A count neither reading agrees with asks the user, with both switched on; confirming both makes two targets.
  const form = await fieldsHarness({
    pages: [CONTACTS_PAGE],
    rules: [...namedThings("three", COLLECTION_YES, PAGE_YES), ...PHONE_AND_BIRTHDAY, ...OWN_TITLE],
  });
  const asked = await form.run();
  expect(switchesOf(asked)).toMatchObject({
    keys: ["col0", "i:main", "not-listed"],
    on: [CUSTOMERS_LABEL, PAGE_LABEL],
  });
  const confirmed = await form.answer(asked, { value: { targets: ["col0", "i:main"] } });
  expect(traceOf(confirmed).selected).toEqual([CUSTOMERS_LABEL, "i:main"]);
  expect(Object.keys(form.asked("i:main-edit-slot").criteria!)).toEqual([
    "s0",
    "only-shows",
    "none",
  ]);
  expect([confirmed.next, confirmed.summary]).toEqual([{ kind: "pending" }, ROWS_ASKED]);
  // The form's one pick of the collection is the collection alone, on the set path.
  const again = await form.run();
  const alone = await form.answer(again, { value: { targets: ["col0"] } });
  expect(traceOf(alone).selected).toEqual([CUSTOMERS_LABEL]);
  expect(alone.pending!.state).toMatchObject({
    kind: "collection-fields",
    step: "rows",
    editTargets: ["col0"],
  });
  // Something not listed beside the collection leaves the classifier, and says a collection is among what the classifier changes.
  expect(
    (await form.answer(again, { value: { targets: ["col0", "not-listed"] } })).next,
  ).toMatchObject(
    leaves(
      "no-target",
      "the request changes something that is not among the collections, template instances and elements the classifier can change; nothing was saved",
    ),
  );
  // Targets that are no longer this program's things do not resume.
  const gone = {
    ...alone,
    pending: {
      ...alone.pending!,
      state: { ...(alone.pending!.state as Record<string, JsonValue>), editTargets: ["col9"] },
    },
  };
  expect((await form.answer(gone, { value: { fields: PHONE_ROWS } })).next).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_QUESTION_STALE",
      message: expect.stringContaining(
        "the question's targets are not among this program's collections, template instances and elements",
      ),
    },
  });
});

test("a collection answered no folds nothing, a page of another collection is not folded, and two collections are asked their forms in turn and saved as one set", async () => {
  // Two pages of the collection, which is not a target: both are ordinary targets with every slot offered.
  const record = { id: "i:record", name: "ContactPage" };
  const customers = collectionRow("customers", {
    places: [columnsOf("i:main", "ContactsPage"), columnsOf("i:record", "ContactPage")],
  });
  const rules: readonly FieldsRule[] = [
    ...namedThings("two", PAGE_YES, /^edit-candidate-i:record$/u),
    [/-edit-slot$/u, "none"],
  ];
  const pages = await fieldsHarness({
    message: "change both contact pages",
    collections: [customers],
    pages: [CONTACTS_PAGE, record],
    rules,
  });
  const unfolded = await pages.run();
  expect(traceOf(unfolded).selected).toEqual(["i:main", "i:record"]);
  expect(Object.keys(pages.asked("i:main-edit-slot").criteria!)).toEqual(["s0", "s1", "none"]);
  expect(prefillIds(pages)).toEqual([]);
  expect(unfolded.next).toMatchObject(
    leaves("no-covering-slot", "(i:main) makes the change the request asks for"),
  );
  // A request that names the collection lists it, switched off, though the classifier answered it no, when the answers do not settle the targets.
  const named = await fieldsHarness({
    collections: [customers],
    pages: [CONTACTS_PAGE, record],
    rules: [
      ...namedThings("three", PAGE_YES, /^edit-candidate-i:record$/u),
      [/-edit-slot$/u, "none"],
    ],
  });
  expect(switchesOf(await named.run())).toMatchObject({
    keys: ["col0", "i:main", "i:record", "not-listed"],
    on: [PAGE_LABEL, expect.stringMatching(/^ContactPage /u)],
  });

  // A page that shows orders does not count with customers: three counted and two answered yes ask the user.
  const orders = collectionRow("orders", { places: [columnsOf("i:main", "ContactsPage")] });
  const other = await fieldsHarness({
    collections: [collectionRow("customers"), orders],
    pages: [CONTACTS_PAGE],
    rules: namedThings("three", COLLECTION_YES, PAGE_YES),
  });
  expect(switchesOf(await other.run())).toMatchObject({
    keys: ["col0", "i:main", "not-listed"],
    on: [CUSTOMERS_LABEL, PAGE_LABEL],
  });

  // Two collections are two targets, each with its own prefill request and its own line.
  const both = await fieldsHarness({
    message: "add phone to customers and total to orders",
    collections: [collectionRow("customers"), orders],
    pages: [CONTACTS_PAGE],
    rules: [
      ...namedThings("two", COLLECTION_YES, /^edit-candidate-col1$/u),
      [/collection customers: does it ask for a field called "phone"/u, 1],
      [/collection orders: does it ask for a field called "total"/u, 1],
    ],
  });
  const first = await both.run();
  expect(both.sent().slice(3)).toEqual([
    prefillIds(both, "col0"),
    prefillIds(both, "col1"),
    REVIEW_SET_IDS,
  ]);
  expect(both.states.at(-1)).toMatchObject({
    built: [fieldsLine("customers", "phone"), fieldsLine("orders", "total")],
  });
  expect(traceOf(first).interpretations).toEqual([
    fieldsSaid("customers", "phone"),
    fieldsSaid("orders", "total"),
  ]);
  // One collection at a time: the first one's rows form, then its places step, then the second one's.
  const before = both.sent().length;
  expect(first.pending).toMatchObject({
    question: "Which fields should be added to collection customers? It already has: name, email",
    state: { step: "rows", target: "col0", collection: "customers" },
  });
  const confirm = await both.answer(first, {
    value: { fields: [{ name: "phone", kind: "text" }] },
  });
  // No place can take the customers fields: its places step is a confirmation.
  expect(confirm.pending).toMatchObject({
    question: "Add these fields to collection customers?",
    form: {
      kind: "confirm",
      summary: "Adding the field phone to collection customers. No place lists its fields.",
      approve: "Add the fields",
      reject: "Cancel",
    },
    state: { step: "places", target: "col0", offered: [] },
  });
  const second = await both.answer(confirm, { confirm: true });
  expect(second.pending).toMatchObject({
    question: "Which fields should be added to collection orders? It already has: name, email",
    form: { step: "rows", values: { fields: [{ name: "total" }] } },
    state: {
      step: "rows",
      target: "col1",
      collection: "orders",
      editFields: {
        col0: {
          collection: "customers",
          rows: { fields: [{ name: "phone", kind: "text" }] },
          places: [],
        },
      },
    },
  });
  // The trace keeps the first collection as confirmed and the second as the classifier read it.
  expect(traceOf(second).interpretations).toEqual([
    fieldsSaid("customers", "phone"),
    "  field phone: text",
    fieldsSaid("orders", "total"),
  ]);
  const places = await both.answer(second, {
    value: { fields: [{ name: "total", kind: "number", required: true, default: "0" }] },
  });
  expect(placesOf(places)).toEqual({
    keys: ["p0"],
    labels: ["the list of ContactsPage"],
    on: ["p0"],
  });
  expect(places.pending!.question).toBe(
    "Adding the field total to collection orders. Switch on the places that should also show it.",
  );
  const saved = await both.answer(places, { value: { places: ["p0"] } });
  expect([saved.next, saved.summary]).toEqual([
    { kind: "done" },
    "Changed customers: added the fields phone; orders: added the fields total (the list of ContactsPage: changed)",
  ]);
  // The classifier is asked nothing after its review, and nothing is saved before the last step.
  expect(both.sent()).toHaveLength(before);
  // Each collection's write in the collections' order, then the places' instance updates.
  expect(both.saves()).toEqual([
    {
      operation: "application-write",
      entries: [
        addFields("customers", PHONE),
        addFields("orders", { name: "total", type: "number", required: true, default: 0 }),
        {
          kind: "instance.update",
          id: "i:main",
          changes: { fills: { columns: listOf("name", "email", "total") }, conflicts: "skip" },
        },
      ],
    },
  ]);
  expect(traceOf(saved).interpretations).toEqual([
    fieldsSaid("customers", "phone"),
    "  field phone: text",
    fieldsSaid("orders", "total"),
    "  field total: number, required, default 0",
    "  shown in the list of ContactsPage",
  ]);

  // Two collections that each give one slot a value collide once both are confirmed: the request leaves the classifier.
  const same = await fieldsHarness({
    message: "add phone to customers and total to orders",
    pages: [CONTACTS_PAGE],
    collections: [
      collectionRow("customers", { places: [columnsOf("i:main", "ContactsPage")] }),
      orders,
    ],
    rules: [
      ...namedThings("two", COLLECTION_YES, /^edit-candidate-col1$/u),
      [/collection customers: does it ask for a field called "phone"/u, 1],
      [/collection orders: does it ask for a field called "total"/u, 1],
      [/which kind of value/u, "text"],
    ],
  });
  expect((await same.through()).next).toMatchObject(
    leaves(
      "several-targets",
      "two of the request's changes give slot columns of template instance i:main a value, which one request cannot do; nothing was saved",
    ),
  );
  expect(same.mutate).not.toHaveBeenCalled();
});

test("the prefill names the collection in every question and fills the forms: the rows with kind, required and default, and the switches of the places the request names", async () => {
  const places = [
    columnsOf("i:main", "ContactsPage", { class: "assembly" }),
    editFormOf("i:main", "ContactsPage"),
    columnsOf("i:record", "ContactPage", {
      class: "default-list",
      entries: undefined,
      shown: ["name"],
    }),
  ];
  const read = [
    PICK_CUSTOMERS,
    [/field called "status"/u, 1],
    [/"status" \(status\): which kind/u, "enum"],
    [/"status" \(status\): does the request say that field is required/u, 1],
    [/"status" \(status\): which phrase/u, /^"active"$/u],
  ] as const;
  const message =
    "add a required status field to customers, default active, and show it in the list";
  const h = await fieldsHarness({
    message,
    collections: [collectionRow("customers", { places })],
    rules: [...read, [/the fields it lists/u, 1]],
  });
  const rows = await h.run();
  const about = `${ABOUT_ONE}${CUSTOMERS_THING}`;
  // Per phrase: whether it is a field and its kind, as the creation flow asks them; then required and the default phrase.
  // Every prefill question names the collection it is about.
  const membership = h.asked(/field called "status"/u);
  expect(membership.type).toBe("noul");
  expect(membership.instructions.endsWith(about)).toBe(true);
  const kind = h.asked(/"status" \(status\): which kind/u);
  expect(kind.instructions.endsWith(about)).toBe(true);
  expect(Object.keys(kind.criteria!)).toEqual(
    expect.arrayContaining(["text", "enum", "l0", "missing"]),
  );
  const required = h.asked(/"status" \(status\): does the request say/u);
  expect(required.type).toBe("noul");
  expect(required.instructions.endsWith(about)).toBe(true);
  const fallback = h.asked(/"status" \(status\): which phrase/u);
  expect(fallback.instructions.endsWith(about)).toBe(true);
  // A default's options are the request's phrases but the field's own name, closed by "no default".
  expect(Object.values(fallback.criteria!)).toEqual(
    expect.arrayContaining([
      '"active"',
      '"customers"',
      "The request gives that field no default value, or gives one that is not listed",
    ]),
  );
  expect(Object.values(fallback.criteria!)).not.toContain('"status"');
  // Per place that can be offered, by the place and not the page: the edit form (p1) and the default list (p2), never the place that follows (p0).
  const placeIds = prefillIds(h).filter((id) =>
    /should be shown in this place/u.test(h.asked(id).instructions),
  );
  const placesAsked = placeIds.map((id) => h.asked(id).instructions);
  expect(placesAsked).toHaveLength(2);
  for (const instructions of placesAsked) expect(instructions.endsWith(about)).toBe(true);
  expect(placesAsked[0]).toContain(
    "ContactsPage in src/ContactsPage.tsx (route contacts): the fields its edit form asks (library:EditRecordAction, slot list/rowActions[1]/fields)",
  );
  expect(placesAsked[1]).toContain(
    "ContactPage in src/ContactPage.tsx (route contacts): the fields it lists (library:CollectionPage, slot columns)",
  );
  // The collection's name and its existing fields are no field to add.
  expect(
    h.requests
      .flatMap((questions) => Object.values(questions))
      .some((question) => /field called "(?:customers|name|email)"/u.test(question.instructions)),
  ).toBe(false);
  // The rows form opens with the row as read: its kind, required and its default as typed text.
  expect(rowsOf(rows)).toEqual([
    { name: "status", kind: "enum", values: [], required: true, default: "active" },
  ]);
  expect(traceOf(rows).interpretations).toEqual([fieldsSaid("customers", "status")]);
  // A list of values needs its values: the row as opened does not pass, and the user gives them.
  expect(checkClassifierFormValue(rows.pending!, { fields: rowsOf(rows) })).not.toEqual([]);
  const answer = {
    value: {
      fields: [
        {
          name: "status",
          kind: "enum",
          values: ["active", "closed"],
          required: true,
          default: "active",
        },
      ],
    },
  };
  const asked = await h.answer(rows, answer);
  // A stored list starts on (the edit form); a list on its default columns starts off unless the request names it, as here.
  expect(placesOf(asked)).toEqual({
    keys: ["p1", "p2"],
    labels: ["the edit form of ContactsPage", "the list of ContactPage"],
    on: ["p1", "p2"],
  });
  expect(asked.pending!.question).toBe(
    "Adding the field status to collection customers. These places follow the collection and gain it with nothing more to save: " +
      "the list of ContactsPage. Switch on the places that should also show it.",
  );
  const unnamed = await fieldsHarness({
    message,
    collections: [collectionRow("customers", { places })],
    rules: read,
  });
  expect(placesOf(await unnamed.answer(await unnamed.run(), answer)).on).toEqual(["p1"]);
});

test("a tie in the prefill leaves its part to the forms: an unsure field is left out, a tied kind is not read, a tied required is off, a tied default is empty and a tied place is not named", async () => {
  const places = [
    columnsOf("i:record", "ContactPage", {
      class: "default-list",
      entries: undefined,
      shown: ["name"],
    }),
  ];
  const h = await fieldsHarness({
    message: "add a required status field and a priority to customers, default active",
    collections: [collectionRow("customers", { places })],
    rules: [
      PICK_CUSTOMERS,
      [/field called "status"/u, 1],
      [/field called "priority"/u, 0.5],
      [/"status" \(status\): which kind/u, { tie: [/^Free text$/u, /^One of a fixed list/u] }],
      [/"status" \(status\): does the request say that field is required/u, 0.5],
      [/"status" \(status\): which phrase/u, { tie: [/^"active"$/u, /^"default active"$/u] }],
      [/should be shown in this place/u, 0.5],
    ],
  });
  const rows = await h.run();
  // No tie of the prefill is the user's question: the form opens with the name alone.
  expect([rows.next, rows.summary]).toEqual([{ kind: "pending" }, ROWS_ASKED]);
  expect(rowsOf(rows)).toEqual([{ name: "status" }]);
  expect(traceOf(rows).interpretations).toEqual([fieldsSaid("customers", "status")]);
  // The tied place is not named: the default list starts off.
  expect(
    placesOf(await h.answer(rows, { value: { fields: [{ name: "status", kind: "text" }] } })),
  ).toMatchObject({ keys: ["p0"], on: [] });

  // Required with a default that is a number: a number is no field name, and is a default's option.
  const number = await fieldsHarness({
    message: "add a required priority number to customers, default 3",
    rules: [
      PICK_CUSTOMERS,
      [/field called "priority"/u, 1],
      [/"priority" \(priority\): which kind/u, "number"],
      [/"priority" \(priority\): does the request say that field is required/u, 1],
      [/"priority" \(priority\): which phrase/u, /^"3"$/u],
    ],
  });
  expect(rowsOf(await number.run())).toEqual([
    { name: "priority", kind: "number", required: true, default: "3" },
  ]);
  expect(
    number.requests
      .flatMap((questions) => Object.values(questions))
      .some((question) => question.instructions.includes('field called "3"')),
  ).toBe(false);
  // Left without a default, the row opens required with its default empty.
  const unstated = await fieldsHarness({
    message: "add a required priority number to customers, default 3",
    rules: [
      PICK_CUSTOMERS,
      [/field called "priority"/u, 1],
      [/"priority" \(priority\): which kind/u, "number"],
      [/"priority" \(priority\): does the request say that field is required/u, 1],
    ],
  });
  const opened = await unstated.run();
  expect(rowsOf(opened)).toEqual([{ name: "priority", kind: "number", required: true }]);
  // The form's check asks the user for the default before anything is saved.
  expect(checkClassifierFormValue(opened.pending!, { fields: rowsOf(opened) })).toEqual([
    {
      path: ["fields", 0, "default"],
      expected: "a default: a required field needs a value for the records that already exist",
    },
  ]);
  expect(
    checkClassifierFormValue(opened.pending!, {
      fields: [{ ...(rowsOf(opened)[0] as object), default: "3" }],
    }),
  ).toEqual([]);
});

test("overlapping names the classifier answers yes are one field, named by the one classifier is surer of, on a resumed turn too; a part of several names is none", async () => {
  const cases: readonly [string, readonly FieldsRule[], readonly JsonValue[]][] = [
    // Field rows 2 and 3 with the live answers.
    [
      "add a phone number, a birthday date and a newsletter checkbox to customers",
      [
        [/field called "phone"/u, 0.55],
        [/field called "phone number"/u, 0.93],
        [/field called "birthday"/u, 0.61],
        [/field called "birthday date"/u, 0.79],
        [/field called "newsletter"/u, 0.43],
        [/field called "newsletter checkbox"/u, 0.61],
        [/"phone number" \(phoneNumber\): which kind/u, "text"],
        [/"birthday date" \(birthdayDate\): which kind/u, "date"],
        [/"newsletter checkbox" \(newsletterCheckbox\): which kind/u, "boolean"],
      ],
      [
        { name: "phoneNumber", kind: "text" },
        { name: "birthdayDate", kind: "date" },
        { name: "newsletterCheckbox", kind: "boolean" },
      ],
    ],
    [
      "add a required priority number to customers, 3 by default",
      [
        [/field called "priority"/u, 0.86],
        [/field called "priority number"/u, 0.66],
        [/"priority" \(priority\): which kind/u, "number"],
        [/"priority" \(priority\): does the request say that field is required/u, 1],
        [/"priority" \(priority\): which phrase/u, /^"3"$/u],
      ],
      [{ name: "priority", kind: "number", required: true, default: "3" }],
    ],
    // Equally sure: the longer phrase names the field.
    [
      "add a birthday date to customers",
      [
        [/field called "birthday(?: date)?"/u, 0.8],
        [/which kind/u, "date"],
      ],
      [{ name: "birthdayDate", kind: "date" }],
    ],
    // Inside several names at one place: the longest holds it, and the three are one field.
    [
      "add a work phone number to customers",
      [
        [/field called "phone"/u, 0.9],
        [/field called "phone number"/u, 0.8],
        [/field called "work phone number"/u, 0.7],
        [/which kind/u, "text"],
      ],
      [{ name: "phone", kind: "text" }],
    ],
    // A part of two names is neither; a name that also stands on its own is its own field.
    [
      "add a home phone and a work phone to customers",
      [
        [/field called "(?:phone|home phone|work phone)"/u, 1],
        [/which kind/u, "text"],
      ],
      [
        { name: "homePhone", kind: "text" },
        { name: "workPhone", kind: "text" },
      ],
    ],
    [
      "add a phone and a work phone to customers",
      [
        [/field called "(?:phone|work phone)"/u, 1],
        [/which kind/u, "text"],
      ],
      [
        { name: "phone", kind: "text" },
        { name: "workPhone", kind: "text" },
      ],
    ],
  ];
  for (const [message, rules, rows] of cases) {
    const h = await fieldsHarness({ message, rules: [PICK_CUSTOMERS, ...rules] });
    const opened = await h.run();
    expect(rowsOf(opened), message).toEqual(rows);
    // The review reads the merged names only.
    expect(traceOf(opened).interpretations, message).toEqual([
      fieldsSaid("customers", ...rows.map((row) => (row as { name: string }).name)),
    ]);
  }
  // A tied review is the user's; the resumed turn reads the classifier's recorded answers and names the same field.
  const [message, rules, rows] = cases[1]!;
  const h = await fieldsHarness({
    message,
    rules: [PICK_CUSTOMERS, ...rules, [/^review1-unasked$/u, 0.5]],
  });
  const asked = await h.run();
  expect(asked.pending!.state, asked.summary).toMatchObject({
    kind: "tie",
    question: "review1-unasked",
  });
  // A yes the word alone does not give back is recorded with its probability.
  expect(
    Object.values((asked.pending!.state as { decisions: Record<string, unknown> }).decisions),
  ).toEqual(expect.arrayContaining(["yes 0.86", "yes 0.66"]));
  const resumed = await h.answer(asked, { option: "no" });
  expect(rowsOf(resumed)).toEqual(rows);
});

test("a request that names only an existing field, or no field the classifier finds, leaves the classifier before the review; a link field's stored key is a taken name", async () => {
  // The existing field's phrase is not asked, and the classifier finds no other field.
  for (const message of ["add an email field to customers", ADD_PHONE]) {
    const h = await fieldsHarness({ message, rules: [PICK_CUSTOMERS] });
    const outcome = await h.run();
    expect(outcome.next, message).toMatchObject(
      leaves(
        "no-construction",
        "the request names no new field to add to collection customers; nothing was saved",
      ),
    );
    expect(
      h.requests
        .flatMap((questions) => Object.values(questions))
        .some((question) => question.instructions.includes('field called "email"')),
      message,
    ).toBe(false);
    expect(prefillIds(h).length, message).toBeGreaterThan(0);
    expect(h.sent().flat(), message).not.toContain("review1-leftover");
    expect(outcome.pending).toBeUndefined();
  }
  // A link field `owner` is stored as `ownerId`: neither is a name a new field may take, in the prefill or in the form.
  const linked = collectionRow("customers", {
    fields: [
      { name: "name", descriptor: { type: "text", required: true } },
      {
        name: "owner",
        descriptor: { type: "relationship", collection: "customers", required: false } as never,
      },
    ],
  });
  const h = await fieldsHarness({
    message: "add ownerId and phone to customers",
    collections: [linked],
    rules: [PICK_CUSTOMERS, [/field called "phone"/u, 1]],
  });
  const rows = await h.run();
  expect(
    h.requests
      .flatMap((questions) => Object.values(questions))
      .some((question) => /field called "ownerId"/iu.test(question.instructions)),
  ).toBe(false);
  expect(rowsOf(rows).map((row) => (row as { name: string }).name)).toEqual(["phone"]);
  expect(rows.pending!.state).toMatchObject({ taken: ["name", "owner", "ownerId"] });
  expect(
    checkClassifierFormValue(rows.pending!, { fields: [{ name: "ownerId", kind: "text" }] }),
  ).toEqual([{ path: ["fields", 0, "name"], expected: expect.stringContaining("ownerId") }]);
});

const RECORDED_FIELDS: readonly JsonValue[] = [
  { name: "name", type: "text", required: true },
  { name: "email", type: "text" },
];
const ASSEMBLY_OWNER = {
  kind: "assembly",
  assembly: "a:contacts",
  part: "collection",
  instance: "i:col",
  param: "fields",
  recorded: RECORDED_FIELDS,
  slot: "fields",
  fields: {},
} as const;
const PART = { ...CONTACTS_PAGE, assembly: "a:contacts" };

test("a collection whose owner cannot be written, or whose owner is also another target, leaves the classifier before the review", async () => {
  const unwritable = [
    [
      collectionRow("customers", {
        owner: { kind: "none", reason: "template-instance", instance: "i:page" },
      }),
      "collection customers is declared inside template instance i:page, where the classifier cannot add fields to it",
    ],
    [
      collectionRow("customers", {
        owner: { kind: "none", reason: "needs-repair", assembly: "a:contacts" },
      }),
      "collection customers cannot take new fields until assembly a:contacts is repaired",
    ],
    [
      collectionRow("customers", {
        owner: { kind: "none", reason: "needs-repair", instance: "i:col" },
      }),
      "collection customers cannot take new fields until template instance i:col is repaired",
    ],
    [
      collectionRow("customers", { fields: "unreadable" }),
      "the fields of collection customers cannot be read",
    ],
  ] as const;
  for (const [collection, detail] of unwritable) {
    const h = await fieldsHarness({
      collections: [collection],
      rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
    });
    const outcome = await h.run();
    // It is still listed; choosing it leaves the classifier with nothing more asked.
    expect(outcome.next, detail).toMatchObject(
      leaves("unsupported-target", `${detail}; nothing was saved`),
    );
    expect(prefillIds(h), detail).toEqual([]);
    expect(h.sent().flat(), detail).not.toContain("review1-leftover");
  }
  // An owner the catalog refuses with a named repair: the refusal says why and carries the repair.
  const upgrade = {
    code: "KST_TEMPLATE_VERSION_UNAVAILABLE",
    id: "upgrade-assembly",
    params: { id: "a:contacts", versions: "current" },
  } as const;
  const cause =
    "Assembly a:contacts pins blueprint CRUD version v:old, which the library no longer holds (it holds v:new); " +
    'application_write operation {kind:"assembly.update",id:"a:contacts",changes:{repair:{kind:"upgrade",versions:"current"}}} upgrades it to v:new and resets every part\'s state';
  const stale = collectionRow("customers", {
    owner: {
      kind: "none",
      reason: "needs-repair",
      assembly: "a:contacts",
      repair: { ...upgrade, cause },
    },
  });
  const refused = await fieldsHarness({
    collections: [stale],
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
  });
  const outcome = await refused.run();
  expect(outcome.next).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
      message: expect.stringContaining(
        `collection customers cannot take new fields until assembly a:contacts is repaired: ${cause}; nothing was saved`,
      ),
      repair: {
        id: "use-pi-for-uncovered",
        params: { reason: "unsupported-target", part: null, ownerRepair: upgrade },
      },
    },
  });
  expect(prefillIds(refused)).toEqual([]);

  // The collection's write is an update of its assembly, and a part of that assembly has a change of its own.
  const owned = collectionRow("customers", {
    owner: ASSEMBLY_OWNER,
    places: [columnsOf("i:main", "ContactsPage")],
  });
  const part = await fieldsHarness({
    collections: [owned],
    pages: [PART],
    rules: [...namedThings("two", COLLECTION_YES, PAGE_YES), ...PHONE_AND_BIRTHDAY, ...OWN_TITLE],
  });
  const collides = `the request changes assembly a:contacts and also its part ${PAGE_LABEL}, which one request cannot do; nothing was saved`;
  expect((await part.run()).next).toMatchObject(leaves("several-targets", collides));
  expect(part.sent().flat()).not.toContain("review1-leftover");
  // The same page named only as a place to show the fields is dropped before that check.
  const shows = await fieldsHarness({
    collections: [owned],
    pages: [PART],
    rules: [
      ...namedThings("two", COLLECTION_YES, PAGE_YES),
      ...PHONE_AND_BIRTHDAY,
      [/^i:main-edit-slot$/u, "only-shows"],
    ],
  });
  expect((await shows.run()).pending!.state).toMatchObject({
    kind: "collection-fields",
    step: "rows",
  });
  // A tie between that answer and a slot of the page is the user's: the page counts as no part
  // until it is answered, and the replay checks the collision with the answer.
  const tied = await fieldsHarness({
    collections: [owned],
    pages: [PART],
    rules: [
      ...namedThings("two", COLLECTION_YES, PAGE_YES),
      ...PHONE_AND_BIRTHDAY,
      [/^i:main-edit-slot$/u, { tie: [/^titleField \(/u, /^nothing of its own/u] }],
      [/^i:main-edit-value/u, /email/u],
    ],
  });
  const asked = await tied.run();
  expect(asked.next, asked.summary).toEqual({ kind: "pending" });
  expect(asked.pending!.state).toMatchObject({
    kind: "tie",
    question: "i:main-edit-slot",
    editTargets: ["col0", "i:main"],
  });
  expect(optionsOf(asked).map((option) => option.key)).toEqual(["s0", "only-shows"]);
  const only = await tied.answer(asked, { option: "only-shows" });
  expect(only.pending!.state).toMatchObject({ kind: "collection-fields", step: "rows" });
  expect(traceOf(only).selected).toEqual([CUSTOMERS_LABEL]);
  expect((await tied.answer(asked, { option: "s0" })).next).toMatchObject(
    leaves("several-targets", collides),
  );
  // The assembly's own parameter as another target is the same assembly updated twice.
  const twice = await fieldsHarness({
    collections: [collectionRow("customers", { owner: ASSEMBLY_OWNER })],
    pages: [PART],
    rules: [
      ...namedThings("two", COLLECTION_YES, PAGE_YES),
      ...PHONE_AND_BIRTHDAY,
      [/^i:main-edit-slot$/u, /^parameter titleField of CRUD/u],
      [/^i:main-edit-value/u, /email/u],
    ],
  });
  expect((await twice.run()).next).toMatchObject(
    leaves(
      "several-targets",
      "two of the things the request changes are changed through assembly a:contacts, which one request updates once; nothing was saved",
    ),
  );

  // A collection written through its own template instance, beside a change of that instance.
  const instance = { id: "i:col", name: "Customers", item: "library:Collection" };
  const written = collectionRow("customers", {
    owner: { kind: "instance", instance: "i:col", slot: "fields", recorded: {} },
  });
  const decl = [{ instance: "i:col", path: "src/customers.ts", name: "Customers", index: 0 }];
  const own: readonly FieldsRule[] = [
    [/^i:col-edit-slot$/u, /^titleField \(/u],
    [/^i:col-edit-value/u, /email/u],
  ];
  const beside = await fieldsHarness({
    collections: [written],
    pages: [instance],
    owned: decl,
    rules: [
      ...namedThings("two", COLLECTION_YES, /^edit-candidate-i:col$/u),
      ...PHONE_AND_BIRTHDAY,
      ...own,
    ],
  });
  const besides =
    "the request adds fields to collection customers and also changes its template instance Customers (library:Collection) in src/Customers.tsx, which one request cannot do; nothing was saved";
  expect((await beside.run()).next).toMatchObject(leaves("several-targets", besides));
  expect(beside.sent().flat()).not.toContain("review1-leftover");
  // The instance's change still open as a question is the same collision: no answer to it undoes it.
  const open = await fieldsHarness({
    collections: [written],
    pages: [instance],
    owned: decl,
    rules: [
      ...namedThings("two", COLLECTION_YES, /^edit-candidate-i:col$/u),
      ...PHONE_AND_BIRTHDAY,
      [/^i:col-edit-slot$/u, { tie: [/^titleField \(/u, /^columns \(/u] }],
    ],
  });
  const stopped = await open.run();
  expect(stopped.next).toMatchObject(leaves("several-targets", besides));
  expect(stopped.pending).toBeUndefined();
  // Another collection's own instance beside it is no collision: each is written through its own instance.
  const orders = collectionRow("orders", {
    owner: { kind: "instance", instance: "i:ord", slot: "fields", recorded: {} },
  });
  const apart = await fieldsHarness({
    collections: [written, orders],
    pages: [{ id: "i:ord", name: "Orders", item: "library:Collection" }, instance],
    owned: [...decl, { instance: "i:ord", path: "src/orders.ts", name: "Orders", index: 0 }],
    rules: [
      ...namedThings("two", COLLECTION_YES, /^edit-candidate-i:ord$/u),
      ...PHONE_AND_BIRTHDAY,
      [/^i:ord-edit-slot$/u, /^titleField \(/u],
      [/^i:ord-edit-value/u, /email/u],
    ],
  });
  expect((await apart.run()).pending!.state).toMatchObject({
    kind: "collection-fields",
    step: "rows",
    editTargets: ["col0", "i:ord"],
  });
  // That instance as a part of an assembly another target updates: the message names the collection, not a part called by its label.
  const inside = await fieldsHarness({
    collections: [written],
    pages: [{ ...instance, assembly: "a:contacts" }, PART],
    owned: decl,
    rules: [
      ...namedThings("two", COLLECTION_YES, PAGE_YES),
      ...PHONE_AND_BIRTHDAY,
      [/^i:main-edit-slot$/u, /^parameter titleField of CRUD/u],
      [/^i:main-edit-value/u, /email/u],
    ],
  });
  expect((await inside.run()).next).toMatchObject(
    leaves(
      "several-targets",
      "the request changes assembly a:contacts and also adds fields to collection customers, whose template instance is a part of it, which one request cannot do; nothing was saved",
    ),
  );
});

test("the review of a collection target: a leftover, an unasked change and a line too long to read whole each leave the classifier before any form; a tie resumes on the same target", async () => {
  const picked: readonly FieldsRule[] = [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY];
  const leftover = await fieldsHarness({
    rules: [...picked, [/^review1-leftover$/u, /^date to customers$/u]],
  });
  const left = await leftover.run();
  expect(left.next, left.summary).toMatchObject(
    leaves(
      "leftover",
      "the proposed set of changes does not cover the whole request; nothing was saved",
    ),
  );
  // The exit keeps the plain change, and nothing of the prefill.
  expect(traceOf(left).interpretations).toEqual([fieldsSaid("customers", "phone", "birthday")]);
  const unasked = await fieldsHarness({ rules: [...picked, [/^review1-unasked$/u, 1]] });
  expect((await unasked.run()).next).toMatchObject(leaves("unasked-change", UNASKED));
  // A tie in the review is the user's. The question keeps the collection as the target, and its answer resumes with the classifier asked nothing again.
  const tied = await fieldsHarness({
    rules: [...picked, [/^review1-leftover$/u, { tie: [/^Nothing: /u, /^date to customers$/u] }]],
  });
  const asked = await tied.run();
  expect(asked.pending).toMatchObject({
    state: { kind: "tie", question: "review1-leftover", request: ADD_PHONE, editTargets: ["col0"] },
  });
  const before = tied.sent().length;
  const resumed = await tied.answer(asked, { option: "none" });
  expect([resumed.next, resumed.summary]).toEqual([{ kind: "pending" }, ROWS_ASKED]);
  expect(traceOf(resumed).interpretations).toEqual([fieldsSaid("customers", "phone", "birthday")]);
  expect(tied.sent()).toHaveLength(before);
  // A tie on a change the request did not ask for shows the user the plain change, not the review's sentence about the forms.
  const unsure = await fieldsHarness({ rules: [...picked, [/^review1-unasked$/u, 0.5]] });
  const shown = await unsure.run();
  expect(shown.pending!.question).toBe(
    `The request would be saved as these changes: ${fieldsSaid("customers", "phone", "birthday")}. Does this change anything the request did not ask for?`,
  );
  expect((await unsure.answer(shown, { option: "no" })).pending!.state).toMatchObject({
    kind: "collection-fields",
    step: "rows",
  });

  // A field name longer than the review state holds: the line is not cut, and the review is not asked.
  const word = "x".repeat(4100);
  const long = await fieldsHarness({
    message: `add ${word} to customers`,
    rules: [PICK_CUSTOMERS, [new RegExp(`field called "${word}"`, "u"), 1]],
  });
  const outcome = await long.run();
  expect(outcome.next, outcome.summary).toMatchObject(
    leaves(
      "unaskable",
      "a collection's change is too long for the review to read whole; nothing was saved",
    ),
  );
  expect(long.sent().flat()).not.toContain("review1-leftover");
});

// Requests that must not save. Each case scripts the classifier's
// answers and asserts the controller's exit, on the single path and once beside an element.

/** `message` with a change of the heading beside it, read as two things: the collection and the element. */
const besideHeading = (
  message: string,
  said: readonly (readonly [RegExp, number])[] = [],
  picks: Readonly<Record<string, ScriptedPick>> = {},
) =>
  severalHarness([[H1, 1], [/ask to add fields to the collection customers/u, 1], ...said], "two", {
    message: `${message} and make the heading say "Go"`,
    collections: [collectionRow("customers")],
    picks,
  });

test("removing a field or changing its kind names only a field the collection has: the prefill finds no field to add, and the request leaves the classifier with no review, no form and no save", async () => {
  const detail = "the request names no new field to add to collection customers; nothing was saved";
  for (const message of [
    "remove the email field from customers",
    "make the email field of customers a number",
  ]) {
    // The single path. The taken field's phrase is not asked, and the classifier finds no other field.
    const h = await fieldsHarness({ message, rules: [PICK_CUSTOMERS] });
    const outcome = await h.run();
    expect(outcome.next, message).toMatchObject(leaves("no-construction", detail));
    expect(
      h.requests
        .flatMap((questions) => Object.values(questions))
        .some((question) => question.instructions.includes('field called "email"')),
      message,
    ).toBe(false);
    expect(prefillIds(h).length, message).toBeGreaterThan(0);
    expect(h.sent().flat(), message).not.toContain("review1-leftover");
    expect(outcome.pending, message).toBeUndefined();
    expect(h.places, message).not.toHaveBeenCalled();
    expect(h.mutate, message).not.toHaveBeenCalled();
    // Beside an element: the collection's target has no change, which ends the whole request.
    const beside = await besideHeading(message);
    const left = await beside.run();
    expect(left.next, message).toMatchObject(leaves("no-construction", detail));
    expect(
      beside.requests
        .flatMap((questions) => Object.values(questions))
        .some((question) => question.instructions.includes('field called "email"')),
      message,
    ).toBe(false);
    expect(prefillIds(beside).length, message).toBeGreaterThan(0);
    expect(beside.sent().flat(), message).not.toContain("review1-leftover");
    expect(left.pending, message).toBeUndefined();
    expect(beside.mutate, message).not.toHaveBeenCalled();
  }
});

test("a rename whose new name the classifier reads as a field to add, alone or mixed with an addition, is named by the review's leftover: the request leaves the classifier with no form and no save", async () => {
  const detail = "the proposed set of changes does not cover the whole request; nothing was saved";
  const cases = [
    // The new name is read as a field to add; the review finds the rename uncovered.
    { message: "rename email to mail in customers", found: ["mail"], leftover: /^rename email$/u },
    // An addition with a rename beside it: the addition is covered, the rename is not.
    {
      message: "add phone to customers and rename email to mail",
      found: ["phone"],
      leftover: /^rename email$/u,
    },
  ] as const;
  for (const { message, found, leftover } of cases) {
    const fields = found.map((name): readonly [RegExp, number] => [
      new RegExp(`field called "${name}"`, "u"),
      1,
    ]);
    // The single path.
    const h = await fieldsHarness({
      message,
      rules: [PICK_CUSTOMERS, ...fields, [/^review1-leftover$/u, leftover]],
    });
    const outcome = await h.run();
    expect(outcome.next, message).toMatchObject(leaves("leftover", detail));
    // The review read the addition classifier found, and nothing of the rename.
    expect(h.states.at(-1), message).toMatchObject({
      built: [fieldsLine("customers", ...found)],
      review_round: 1,
    });
    expect(traceOf(outcome).interpretations, message).toEqual([fieldsSaid("customers", ...found)]);
    expect(outcome.pending, message).toBeUndefined();
    expect(h.places, message).not.toHaveBeenCalled();
    expect(h.mutate, message).not.toHaveBeenCalled();
    // Beside an element: the one review of the set names the rename, and neither change is saved.
    const beside = await besideHeading(message, fields, { "review1-leftover": leftover });
    const left = await beside.run();
    expect(left.next, message).toMatchObject(leaves("leftover", detail));
    expect(traceOf(left).interpretations, message).toEqual(
      expect.arrayContaining([fieldsSaid("customers", ...found), `change ${H1_LABEL}`]),
    );
    expect(left.pending, message).toBeUndefined();
    expect(beside.mutate, message).not.toHaveBeenCalled();
  }
});

test("a run nobody can answer adds no field: it ends when the collection is settled as a target, before the prefill request", async () => {
  const generation = {
    kind: "generate",
    origin: "application",
    instructions: "run",
    runLine: "The run cannot ask.",
  } as const;
  const detail =
    "adding fields to collection customers takes a user's answers in its forms, and this run has no user; nothing was saved";
  for (const route of ["classifier-only", "classifier-then-agent"] as const) {
    const h = await fieldsHarness({ rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY] });
    const outcome = await h.run({ mode: "generation", route, generation });
    if (route === "classifier-only")
      expect(outcome.next, outcome.summary).toMatchObject(leaves("unsupported-target", detail));
    else
      expect(outcome.next, outcome.summary).toMatchObject({
        kind: "handoff",
        prompt: expect.stringContaining(detail),
      });
    expect(prefillIds(h)).toEqual([]);
    expect(h.sent().flat()).not.toContain("review1-leftover");
  }
  // A run that may ask reaches the prefill, the review and the rows form.
  const interactive = await fieldsHarness({ rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY] });
  const outcome = await interactive.run({
    mode: "generation",
    generation: { ...generation, interactive: true },
  });
  expect(prefillIds(interactive).length).toBeGreaterThan(0);
  expect([outcome.next, outcome.summary]).toEqual([{ kind: "pending" }, ROWS_ASKED]);
});

// The user's two steps per collection, after the review.

test("the rows form opens with what the classifier read and lists the existing fields in its question; its answer is checked from its state, by the host and again by the turn", async () => {
  const h = await fieldsHarness({
    pages: [CONTACTS_PAGE],
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
  });
  const asked = await h.run();
  expect(asked.pending).toMatchObject({
    question: "Which fields should be added to collection customers? It already has: name, email",
    form: { kind: "input", step: "rows", values: { fields: PHONE_ROWS } },
    state: {
      format: 6,
      kind: "collection-fields",
      step: "rows",
      target: "col0",
      collection: "customers",
      request: ADD_PHONE,
      existing: ["customers"],
      taken: ["name", "email"],
      editTargets: ["col0"],
    },
  });
  expect((asked.pending!.state as { fingerprint: unknown }).fingerprint).toEqual({
    head: expect.any(String),
    draft: "clean",
    catalog: expect.any(String),
  });
  // The host checks an answer from the state alone: a refused one goes back to the form with its issues, and no turn starts.
  const check = (fields: JsonValue) => checkClassifierFormValue(asked.pending!, { fields });
  expect(check([{ name: "email", kind: "text" }])).toEqual([
    {
      path: ["fields", 0, "name"],
      expected: "a name no other field has: email is already a field",
    },
  ]);
  expect(check([{ name: "vip", kind: "boolean", required: true }])).toEqual([
    {
      path: ["fields", 0, "default"],
      expected: "a default: a required field needs a value for the records that already exist",
    },
  ]);
  expect(check([{ name: "owner", kind: "link:customers", required: true }])).toEqual([
    {
      path: ["fields", 0, "required"],
      expected: "off: a link takes no default, so it cannot be required",
    },
  ]);
  expect(check([])).not.toEqual([]);
  expect(check(PHONE_ROWS)).toEqual([]);
  // The turn reads the same check: an answer the host did not check does not resume, and neither does an answer of another kind.
  expect(
    (await h.answer(asked, { value: { fields: [{ name: "email", kind: "text" }] } })).next,
  ).toMatchObject(stale("unreadable"));
  expect((await h.answer(asked, { value: { places: [] } })).next).toMatchObject(
    stale("unreadable"),
  );
  expect((await h.answer(asked, { confirm: true })).next).toMatchObject(stale("unreadable"));
  expect(h.places).not.toHaveBeenCalled();
  expect(h.mutate).not.toHaveBeenCalled();

  // The existing fields are text, cut where the question would pass the protocol's limit.
  const many = collectionRow("customers", {
    fields: Array.from({ length: 600 }, (_, index) => ({
      name: `field${index}`,
      descriptor: { type: "text", required: false },
    })),
  });
  const long = await fieldsHarness({
    collections: [many],
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
  });
  const cut = await long.run();
  expect(cut.pending!.question).toHaveLength(4096);
  expect(cut.pending!.question).toMatch(
    /^Which fields should be added to collection customers\? It already has: field0, field1, /u,
  );
  expect(() => ownHelmClassifierPendingV2(JSON.parse(JSON.stringify(cut.pending)))).not.toThrow();
});

test("a typed reply to the rows form edits it as the creation form's does: it adds a row, shows the form again, and the row is saved", async () => {
  const rules: FieldsRule[] = [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY];
  const h = await fieldsHarness({ pages: [CONTACTS_PAGE], rules });
  const asked = await h.run();
  // The reply's turn says the message answers the question; the edit round reads the row it adds and its kind.
  rules.push(
    [/^q1$/u, "answer"],
    [/Which phrase names the first one it adds/u, /^"fax"$/u],
    [/which Kind does it give the first Field/u, /^number$/u],
  );
  const before = h.sent().length;
  const edited = await h.reply(asked, "also add a fax number");
  expect([edited.next, edited.summary]).toEqual([
    { kind: "pending" },
    `Edited the form: ${asked.pending!.question}`,
  ]);
  expect(h.requests[before]!.answer!.criteria).toEqual({
    "edit-form": "The message changes values of the form",
  });
  expect(
    h
      .sent()
      .slice(before + 1)
      .flat()
      .every((id) => id.startsWith("form-edit-")),
  ).toBe(true);
  const fields = [...PHONE_ROWS, { name: "fax", kind: "number" }];
  expect(edited.pending).toEqual({
    ...asked.pending!,
    form: { ...asked.pending!.form, values: { fields } },
  });
  // The edited form is answered like the first.
  const saved = await h.through(edited);
  expect(saved.next, saved.summary).toEqual({ kind: "done" });
  expect(h.saves()).toEqual([
    {
      operation: "application-write",
      entries: [
        addFields("customers", PHONE, BIRTHDAY, { name: "fax", type: "number" }),
        {
          kind: "instance.update",
          id: "i:main",
          changes: {
            fills: { columns: listOf("name", "email", "phone", "birthday", "fax") },
            conflicts: "skip",
          },
        },
      ],
    },
  ]);
});

test("what the user answers is not reviewed again: a row added, a row deleted, a changed kind and a place switched off all save", async () => {
  const h = await fieldsHarness({
    pages: [CONTACTS_PAGE],
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
  });
  const rows = await h.run();
  const before = h.sent().length;
  // The birthday row is deleted, phone becomes a required list of values, and fax is added.
  const places = await h.answer(rows, {
    value: {
      fields: [
        { name: "phone", kind: "enum", values: ["home", "work"], required: true, default: "home" },
        { name: "fax", kind: "number" },
      ],
    },
  });
  // The per-place read is asked with the fields the user confirmed.
  const confirmed: readonly JsonValue[] = [
    { name: "phone", type: "enum", values: ["home", "work"], required: true, default: "home" },
    { name: "fax", type: "number" },
  ];
  expect(h.places.mock.calls).toEqual([[CUSTOMERS, confirmed]]);
  expect(placesOf(places)).toEqual({
    keys: ["p0"],
    labels: ["the list of ContactsPage"],
    on: ["p0"],
  });
  expect(places.pending!.state).toMatchObject({
    kind: "collection-fields",
    step: "places",
    target: "col0",
    collection: "customers",
    offered: ["p0"],
  });
  expect(h.mutate).not.toHaveBeenCalled();
  const saved = await h.answer(places, { value: { places: [] } });
  expect([saved.next, saved.summary]).toEqual([
    { kind: "done" },
    "Changed customers: added the fields phone, fax",
  ]);
  // The classifier is asked nothing after its review.
  expect(h.sent()).toHaveLength(before);
  // One entry left is its single operation: the collection's write. The place switched off is sent as nothing.
  expect(h.saves()).toEqual([
    { operation: "nf-edit", nfEdit: addFields("customers", ...confirmed).nfEdit },
  ]);
  expect(traceOf(saved).interpretations).toEqual([
    fieldsSaid("customers", "phone", "fax"),
    '  field phone: list of values (home, work), required, default "home"',
    "  field fax: number",
    "  not added to the list of ContactsPage",
  ]);
  expect(() => ownHelmClassifierTraceV1(JSON.parse(JSON.stringify(saved.trace)))).not.toThrow();
});

test("a place the collection's write would refuse on leaves the classifier after the rows form; a read that refuses checked fields is the controller's fault and saves nothing", async () => {
  const form = columnsOf("i:main", "ContactsPage", {
    class: "assembly",
    source: "create-fields",
    address: "create/fields",
    node: "c:create",
    slot: "fields",
  });
  const collection = collectionRow("customers", { places: [form] });
  const detail =
    "adding phone, birthday to collection customers would refuse on the create form of ContactsPage: the steps of its create form are set by hand, " +
    "and the new inputs would be in none of them; nothing was saved";
  for (const route of ["classifier-only", "classifier-then-agent"] as const) {
    const h = await fieldsHarness({
      collections: [collection],
      pages: [CONTACTS_PAGE],
      rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
      places: () => ({
        kind: "places",
        places: [{ place: form, verdict: "refuses", reason: "steps" }],
        derived: [],
      }),
    });
    const outcome = await h.answer(await h.run(), { value: { fields: PHONE_ROWS } }, { route });
    if (route === "classifier-only")
      expect(outcome.next, outcome.summary).toMatchObject(leaves("unsupported-target", detail));
    // Pi receives the request the form was asked for and the fields as the user confirmed them.
    else
      expect((outcome.next as { prompt: string }).prompt).toEqual(
        expect.stringMatching(
          new RegExp(
            `Original request \\(verbatim\\):\\n\`\`\`\\n${ADD_PHONE}\\n[^]*- field phone: text\\n[^]*would refuse on the create form of ContactsPage`,
            "u",
          ),
        ),
      );
    expect(traceOf(outcome).interpretations).toEqual([
      fieldsSaid("customers", "phone", "birthday"),
      "  field phone: text",
      "  field birthday: date",
    ]);
    expect(outcome.pending).toBeUndefined();
    expect(h.mutate).not.toHaveBeenCalled();
  }
  // The form's check passed the fields, so a read that refuses them cannot be mended by the user: a coded refusal, on either route.
  for (const route of ["classifier-only", "classifier-then-agent"] as const) {
    const h = await fieldsHarness({
      rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
      places: () => ({ kind: "refused", reason: "name-taken", field: "phone", message: "taken" }),
    });
    const outcome = await h.answer(await h.run(), { value: { fields: PHONE_ROWS } }, { route });
    expect(outcome.next, outcome.summary).toMatchObject(
      fault(
        "the places of collection customers could not be read for the checked fields (name-taken: phone); nothing was saved",
      ),
    );
    expect(h.mutate).not.toHaveBeenCalled();
  }
  // Nor is a read whose places are not the collection's, in its order: a switch names a place by its position.
  const moved = await fieldsHarness({
    pages: [CONTACTS_PAGE],
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
    places: () => ({
      kind: "places",
      places: [{ place: columnsOf("i:other", "OtherPage"), verdict: "takes", value: [] }],
      derived: [],
    }),
  });
  expect(
    (await moved.answer(await moved.run(), { value: { fields: PHONE_ROWS } })).next,
  ).toMatchObject(fault("were read in another order than the collection lists them"));
});

test("the places step: one switch per place that can take the fields, and a text that names the fields, the places that follow and the places that cannot take them", async () => {
  const filter = { address: "filter", slot: "filter", source: "filter-fields" } as const;
  const places = [
    columnsOf("i:main", "ContactsPage", { class: "assembly" }),
    editFormOf("i:main", "ContactsPage"),
    columnsOf("i:record", "ContactPage", {
      class: "default-list",
      entries: undefined,
      shown: ["name"],
    }),
    columnsOf("i:old", "OldPage", { class: "blocked" }),
    columnsOf("i:lent", "LentPage", { class: "borrowed" }),
    { class: "hand-written", module: "src/Report.tsx", uses: ["table"] } as const,
    columnsOf("i:main", "ContactsPage", { class: "assembly", ...filter }),
    columnsOf("i:cards", "CardsPage"),
    columnsOf("i:wizard", "WizardPage", {
      source: "create-fields",
      address: "fields",
      slot: "fields",
    }),
    columnsOf("i:wide", "WidePage", {
      class: "default-list",
      entries: undefined,
      shown: ["name", "owner"],
    }),
    columnsOf("i:pick", "PickPage", filter),
    columnsOf("i:detail", "DetailPage", { class: "shows", entries: undefined }),
  ];
  const collection = collectionRow("customers", { places });
  const verdicts = (fields: readonly { readonly name: string }[]): PlaceVerdicts =>
    verdictsOf(collection, fields).map((row, index) =>
      index === 6
        ? { place: row.place, verdict: "cannot", reason: "kind", fields: ["phone"] }
        : index === 7
          ? { place: row.place, verdict: "cannot", reason: "cards" }
          : index === 8
            ? { place: row.place, verdict: "cannot", reason: "steps" }
            : index === 9
              ? { place: row.place, verdict: "cannot", reason: "shown", columns: ["owner"] }
              : index === 10
                ? {
                    place: row.place,
                    verdict: "cannot",
                    reason: "kind",
                    fields: ["phone", "birthday"],
                  }
                : row,
    );
  const rules: FieldsRule[] = [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY];
  const h = await fieldsHarness({
    collections: [collection],
    rules,
    places: (_collection, fields) => ({ kind: "places", places: verdicts(fields), derived: [] }),
  });
  const asked = await h.answer(await h.run(), { value: { fields: PHONE_ROWS } });
  expect([asked.next, asked.summary]).toEqual([
    { kind: "pending" },
    "Asked: the places that show the new fields of collection customers",
  ]);
  // One switch per place that takes the fields, keyed by its position in the read: the stored list on, the default list off.
  expect(asked.pending!.form).toMatchObject({
    kind: "input",
    step: "places",
    labels: [{ path: "places", label: "Places that show the new fields" }],
  });
  expect(placesOf(asked)).toEqual({
    keys: ["p1", "p2"],
    labels: ["the edit form of ContactsPage", "the list of ContactPage"],
    on: ["p1"],
  });
  // A derived place that leaves a field out still gains the others; a blocked or hand-written place is said to get nothing written, not to show nothing.
  expect(asked.pending!.question).toBe(
    "Adding the fields phone, birthday to collection customers. " +
      "These places follow the collection and gain them with nothing more to save: the list of ContactsPage; the list of DetailPage. " +
      "These places do not take every new field: " +
      "the list of OldPage: nothing is written to it, because its template instance or its assembly needs a repair first; " +
      "the list of LentPage: nothing is written to it, because its assembly borrows the collection; " +
      "hand-written code in src/Report.tsx: nothing is written to it; " +
      "the filter of ContactsPage: it follows the collection but leaves out phone, and gains the other new fields; " +
      "the list of CardsPage: nothing is written to it, because it shows cards, which list no columns; " +
      "the create form of WizardPage: nothing is written to it, because its create form is split into steps that name every input; " +
      "the list of WidePage: nothing is written to it, because on its default columns it shows owner, which a stored list cannot hold; " +
      "the filter of PickPage: nothing is written to it, because it cannot hold phone, birthday. " +
      "Switch on the places that should also show them.",
  );
  expect(() => ownHelmClassifierPendingV2(JSON.parse(JSON.stringify(asked.pending)))).not.toThrow();
  // The answer's check reads the switches the form offered; none switched on is an answer.
  const check = (on: JsonValue) => checkClassifierFormValue(asked.pending!, { places: on });
  expect(check(["p0"])).toEqual([
    { path: ["places"], expected: "only the places this form lists" },
  ]);
  expect(checkClassifierFormValue(asked.pending!, { fields: PHONE_ROWS })).toEqual([
    { path: ["places"], expected: "only the places this form lists" },
  ]);
  for (const passes of [[], ["p1"], ["p2", "p1"]]) expect(check(passes), passes.join()).toEqual([]);
  expect((await h.answer(asked, { value: { places: ["p0"] } })).next).toMatchObject(
    stale("unreadable"),
  );
  expect((await h.answer(asked, { confirm: true })).next).toMatchObject(stale("unreadable"));

  // A typed reply shows the form again as it was, with a note to use the switches: the classifier reads no place from it.
  rules.push([/^q1$/u, "answer"]);
  const before = h.sent().length;
  const again = await h.reply(asked, "only the list of contacts");
  expect([again.next, again.summary]).toEqual([
    { kind: "pending" },
    `Asked again: ${asked.pending!.question}`,
  ]);
  expect(h.requests[before]!.answer!.criteria).toEqual({
    "edit-form": "The message says which of the listed places show the new fields",
  });
  expect(h.sent()).toHaveLength(before + 1);
  expect(again.pending).toEqual({
    ...asked.pending!,
    note: "A typed reply does not change this form; set the switches directly.",
  });
  expect(h.mutate).not.toHaveBeenCalled();

  // Two places that read the same also say where they are.
  const twin = collectionRow("customers", {
    places: [
      editFormOf("i:main", "ContactsPage"),
      editFormOf("i:main", "ContactsPage", {
        address: "list/rowActions[2]/fields",
        node: "c:copy",
      }),
    ],
  });
  const twins = await fieldsHarness({
    collections: [twin],
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
  });
  expect(
    placesOf(await twins.answer(await twins.run(), { value: { fields: PHONE_ROWS } })).labels,
  ).toEqual([
    "the edit form of ContactsPage (src/ContactsPage.tsx, slot list/rowActions[1]/fields)",
    "the edit form of ContactsPage (src/ContactsPage.tsx, slot list/rowActions[2]/fields)",
  ]);
});

test("a lone field add the host reports unchanged is said of the collection, not of an element", async () => {
  const h = await fieldsHarness({
    pages: [CONTACTS_PAGE],
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
    result: () => ({ status: "unchanged", savedBasis: undefined }),
  });
  const places = await h.answer(await h.run(), { value: { fields: PHONE_ROWS } });
  const same = await h.answer(places, { value: { places: [] } });
  expect([same.next, same.summary]).toEqual([
    { kind: "done" },
    "The collection already has these fields; nothing was changed",
  ]);
  expect(h.saves().map((save) => save.operation)).toEqual(["nf-edit"]);
});

test("with no place that can take the fields the places step is a confirmation: Approve saves, Reject cancels, and a typed reply is one of the two", async () => {
  // An untouched CRUD derives every place: nothing is left to choose.
  const collection = collectionRow("customers", {
    owner: ASSEMBLY_OWNER,
    places: [
      columnsOf("i:main", "ContactsPage", {
        class: "assembly",
        assembly: { id: "a:contacts", part: "main" },
      }),
      { class: "hand-written", module: "src/Report.tsx", uses: ["operation"] },
    ],
  });
  const rules: FieldsRule[] = [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY];
  const h = await fieldsHarness({ collections: [collection], pages: [PART], rules });
  const asked = await h.answer(await h.run(), { value: { fields: PHONE_ROWS } });
  expect([asked.next, asked.summary]).toEqual([
    { kind: "pending" },
    "Asked to confirm the fields to add to collection customers",
  ]);
  expect(asked.pending).toMatchObject({
    question: "Add these fields to collection customers?",
    form: {
      kind: "confirm",
      approve: "Add the fields",
      reject: "Cancel",
      summary:
        "Adding the fields phone, birthday to collection customers. These places follow the collection and gain them with nothing more to save: the list of ContactsPage. " +
        "These places do not take every new field: hand-written code in src/Report.tsx: nothing is written to it.",
    },
    state: {
      kind: "collection-fields",
      step: "places",
      target: "col0",
      collection: "customers",
      offered: [],
    },
  });
  // A confirmation takes no form value.
  expect(checkClassifierFormValue(asked.pending!, { places: [] })).toEqual([]);
  expect((await h.answer(asked, { value: { places: [] } })).next).toMatchObject(
    stale("unreadable"),
  );
  // Reject is the step's cancel: nothing is changed, and nothing is handed on.
  const rejected = await h.answer(asked, { confirm: false }, { route: "classifier-then-agent" });
  expect([rejected.next, rejected.summary]).toEqual([
    { kind: "done", dropped: true },
    "Cancelled; no field was added and nothing was changed",
  ]);
  expect(h.mutate).not.toHaveBeenCalled();
  // A typed reply that says yes is the Approve.
  rules.push([/^q1$/u, "answer"], [/^answer$/u, "approve"]);
  const typed = await h.reply(asked, "yes, add them");
  expect([typed.next, typed.summary]).toEqual([
    { kind: "done" },
    "Changed customers: added the fields phone, birthday",
  ]);
  // One entry is its single operation: the owning assembly's fields parameter, the recorded list then the new entries.
  expect(h.saves()).toEqual([
    {
      operation: "catalog-assembly-update",
      id: "a:contacts",
      params: {
        fields: [
          ...RECORDED_FIELDS,
          { name: "phone", type: "text" },
          { name: "birthday", type: "date" },
        ],
      },
    },
  ]);
});

test("a borrowing assembly's derived form follows: the save clears it in its part's update, after the collection's write, so the part derives it with the new fields", async () => {
  const lent = columnsOf("i:lent", "LentPage", {
    class: "derived",
    source: "create-fields",
    address: "fields",
    slot: "fields",
    assembly: { id: "a:lent", part: "main" },
  });
  const h = await fieldsHarness({
    collections: [collectionRow("customers", { places: [lent] })],
    pages: [
      {
        id: "i:lent",
        name: "LentPage",
        assembly: "a:lent",
        fills: { fields: { kind: "literal", value: ["name", "email"] } },
      },
    ],
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
  });
  const asked = await h.answer(await h.run(), { value: { fields: PHONE_ROWS } });
  expect(asked.pending!.form).toMatchObject({
    kind: "confirm",
    summary:
      "Adding the fields phone, birthday to collection customers. These places follow the collection and gain them with nothing more to save: the create form of LentPage.",
  });
  const saved = await h.answer(asked, { confirm: true });
  expect([saved.next, saved.summary]).toEqual([
    { kind: "done" },
    "Changed customers: added the fields phone, birthday (the create form of LentPage: changed)",
  ]);
  expect(h.saves()).toEqual([
    {
      operation: "application-write",
      entries: [
        {
          kind: "nf-edit",
          nfEdit: {
            operations: [
              {
                kind: "collection.field.add",
                module: { kind: "module", path: "src/customers.ts" },
                collection: "customers",
                fields: [
                  { name: "phone", type: "text" },
                  { name: "birthday", type: "date" },
                ],
              },
            ],
          },
        },
        // As the agent's field add alone, the part's update leaves a part whose hand edits it cannot keep.
        {
          kind: "instance.update",
          id: "i:lent",
          changes: { fills: { fields: null }, conflicts: "skip" },
        },
      ],
    },
  ]);
  // A part it left as it is: the save stands, and the summary says the place is blocked.
  const told = await fieldsHarness({
    collections: [collectionRow("customers", { places: [lent] })],
    pages: [
      {
        id: "i:lent",
        name: "LentPage",
        assembly: "a:lent",
        fills: { fields: { kind: "literal", value: ["name", "email"] } },
      },
    ],
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
    result: () => ({
      application: {
        entries: [
          { index: 0, outcome: "changed" },
          {
            index: 1,
            outcome: "unchanged",
            blocked: { code: "KST_TEMPLATE_INSTANCE_DIVERGED", message: "hand edits" },
          },
        ],
      },
    }),
  });
  const left = await told.answer(
    await told.answer(await told.run(), { value: { fields: PHONE_ROWS } }),
    { confirm: true },
  );
  expect([left.next, left.summary]).toEqual([
    { kind: "done" },
    "Changed customers: added the fields phone, birthday (the create form of LentPage: blocked by hand edits)",
  ]);
});

test("a new enum field's value colors: the save clears each slot the places read lists in its instance's own update, or names its part in the update of its assembly, and leaves a blocked one", async () => {
  const COLORS = { kind: "literal", value: { status: { open: "blue" } } };
  // The host's read decides which slots take colors (an enum field among the new ones); the save
  // clears what it lists and does not check the fields' kinds.
  const colors = [
    { instance: "i:board", address: "colors", template: "library:RecordList" },
    {
      instance: "i:lent",
      address: "colors",
      template: "library:RecordList",
      assembly: { id: "a:lent", part: "main" },
    },
    { instance: "i:gone", address: "colors", template: "library:RecordList", blocked: true },
  ] as const;
  const h = await fieldsHarness({
    collections: [collectionRow("customers", { places: [] })],
    pages: [
      { id: "i:board", name: "Board", fills: { colors: COLORS } },
      { id: "i:lent", name: "LentPage", assembly: "a:lent", fills: { colors: COLORS } },
      { id: "i:gone", name: "Gone", fills: { colors: COLORS } },
    ],
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
    places: (collection, fields) => ({
      kind: "places",
      places: verdictsOf(collection, fields),
      derived: colors,
    }),
  });
  const saved = await h.through();
  expect([saved.next, saved.summary]).toEqual([
    { kind: "done" },
    "Changed customers: added the fields phone, birthday",
  ]);
  const clear = (id: string) => ({
    kind: "instance.update",
    id,
    changes: { fills: { colors: null }, conflicts: "skip" },
  });
  expect(h.saves()).toEqual([
    {
      operation: "application-write",
      entries: [addFields("customers", PHONE, BIRTHDAY), clear("i:board"), clear("i:lent")],
    },
  ]);
  // Beside an update of the part's assembly, that update plans the part again instead.
  const both = await fieldsHarness({
    collections: [collectionRow("customers", { places: [] })],
    pages: [PART],
    rules: [
      ...namedThings("two", COLLECTION_YES, PAGE_YES),
      ...PHONE_AND_BIRTHDAY,
      [/^i:main-edit-slot$/u, /^parameter titleField of CRUD/u],
      [/^i:main-edit-value/u, /email/u],
    ],
    places: (collection, fields) => ({
      kind: "places",
      places: verdictsOf(collection, fields),
      derived: [
        {
          instance: "i:main",
          address: "colors",
          template: "library:CollectionPage",
          assembly: { id: "a:contacts", part: "main" },
        },
      ],
    }),
  });
  const planned = await both.through();
  expect(planned.next, planned.summary).toEqual({ kind: "done" });
  expect(both.saves()).toEqual([
    {
      operation: "application-write",
      entries: [
        addFields("customers", PHONE, BIRTHDAY),
        {
          kind: "assembly.update",
          id: "a:contacts",
          changes: { params: { titleField: "email" }, replan: ["main"] },
        },
      ],
    },
  ]);
});

test("a borrowing assembly's derived form beside an update of that assembly: the assembly's update, after the collection's write, plans the part again instead of the part's own update", async () => {
  const lent = columnsOf("i:main", "ContactsPage", {
    class: "derived",
    source: "create-fields",
    address: "fields",
    slot: "fields",
    assembly: { id: "a:contacts", part: "main" },
  });
  const both: readonly FieldsRule[] = [
    ...namedThings("two", COLLECTION_YES, PAGE_YES),
    ...PHONE_AND_BIRTHDAY,
    [/^i:main-edit-slot$/u, /^parameter titleField of CRUD/u],
    [/^i:main-edit-value/u, /email/u],
  ];
  const h = await fieldsHarness({
    collections: [collectionRow("customers", { places: [lent] })],
    pages: [PART],
    rules: both,
  });
  const saved = await h.through();
  expect(saved.next, saved.summary).toEqual({ kind: "done" });
  expect(h.saves()).toEqual([
    {
      operation: "application-write",
      entries: [
        addFields("customers", PHONE, BIRTHDAY),
        {
          kind: "assembly.update",
          id: "a:contacts",
          changes: { params: { titleField: "email" }, replan: ["main"] },
        },
      ],
    },
  ]);
  expect(saved.summary).toContain("(the create form of ContactsPage: changed)");
  // The summary says what the assembly's update did with the part: one its parameters turn off,
  // or one whose hand edits the new plan cannot keep, which it leaves as it is.
  for (const [replanned, said] of [
    [{ outcome: "removed" }, "removed with its part"],
    [
      {
        outcome: "blocked",
        repair: { code: "KST_TEMPLATE_INSTANCE_DIVERGED", message: "hand edits" },
      },
      "blocked by hand edits",
    ],
  ] as const) {
    const told = await fieldsHarness({
      collections: [collectionRow("customers", { places: [lent] })],
      pages: [PART],
      rules: both,
      result: () => ({
        application: {
          entries: [
            { index: 0, outcome: "changed" },
            {
              index: 1,
              outcome: "changed",
              replanned: [{ part: "main", instance: "i:main", ...replanned }],
            },
          ],
        },
      }),
    });
    const outcome = await told.through();
    expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
    expect(outcome.summary).toContain(`(the create form of ContactsPage: ${said})`);
  }
  // The part's update holding more than the cleared list still collides.
  const owned = await fieldsHarness({
    collections: [
      collectionRow("customers", {
        places: [lent, columnsOf("i:main", "ContactsPage", { address: "list/columns" })],
      }),
    ],
    pages: [PART],
    rules: both,
  });
  expect((await owned.through()).next).toMatchObject(
    leaves(
      "several-targets",
      "the request changes assembly a:contacts and also updates its part i:main to show the new fields, which one request cannot do; nothing was saved",
    ),
  );
});

test("a places step that fits no form leaves the classifier: more than 64 switches, a switch label or a text over the protocol's limit", async () => {
  const pagesOf = (count: number, more: Partial<CollectionSlotPlaceV1> = {}, length = 1) =>
    Array.from({ length: count }, (_, index) =>
      columnsOf(`i:p${index}`, `Page${String(index).padStart(length, "0")}`, more),
    );
  const outcomeOf = async (
    places: readonly CollectionSlotPlaceV1[],
    route: ClassifierTurnInput["route"] = "classifier-only",
  ) => {
    const h = await fieldsHarness({
      collections: [collectionRow("customers", { places })],
      rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
    });
    const outcome = await h.answer(await h.run(), { value: { fields: PHONE_ROWS } }, { route });
    expect(h.mutate).not.toHaveBeenCalled();
    return outcome;
  };
  // 64 switches are one form; 65 are too many to list.
  const most = await outcomeOf(pagesOf(64));
  expect(placesOf(most).keys).toHaveLength(64);
  expect(() => ownHelmClassifierPendingV2(JSON.parse(JSON.stringify(most.pending)))).not.toThrow();
  const many = await outcomeOf(pagesOf(65));
  expect(many.next, many.summary).toMatchObject(
    leaves(
      "unaskable",
      "65 places that can show the new fields of collection customers are too many to list in one question; nothing was saved",
    ),
  );
  expect(many.pending).toBeUndefined();
  expect((await outcomeOf(pagesOf(65), "classifier-then-agent")).next).toMatchObject({
    kind: "handoff",
    prompt: expect.stringContaining("are too many to list in one question"),
  });
  // The form's question holds 4,096 characters: a text of places that follow, longer than that, is not cut.
  const follows = pagesOf(50, { class: "assembly" }, 80);
  const long = await outcomeOf([...follows, columnsOf("i:main", "ContactsPage")]);
  expect(long.next, long.summary).toMatchObject(
    leaves(
      "unaskable",
      "the places of collection customers are too long to show in one question; nothing was saved",
    ),
  );
  // The same text fits a confirmation's summary, which holds more; a longer one does not.
  const summary = await outcomeOf(follows);
  expect(summary.pending!.form).toMatchObject({ kind: "confirm" });
  expect(placesText(summary).length).toBeGreaterThan(4096);
  expect(() =>
    ownHelmClassifierPendingV2(JSON.parse(JSON.stringify(summary.pending))),
  ).not.toThrow();
  const longest = await outcomeOf(pagesOf(200, { class: "assembly" }, 80));
  expect(longest.next, longest.summary).toMatchObject(
    leaves(
      "unaskable",
      "the places of collection customers are too long to show in one question; nothing was saved",
    ),
  );
  // A switch label holds 1,024 characters: a longer place name leaves, one at the limit is a switch.
  const label = await outcomeOf([columnsOf("i:main", "P".repeat(1100))]);
  expect(label.next, label.summary).toMatchObject(
    leaves(
      "unaskable",
      "the places of collection customers are too long to show in one question; nothing was saved",
    ),
  );
  const fits = await fieldsHarness({
    collections: [collectionRow("customers", { places: [columnsOf("i:main", "P".repeat(1000))] })],
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
  });
  const asked = await fits.answer(await fits.run(), { value: { fields: PHONE_ROWS } });
  expect(placesOf(asked).keys).toEqual(["p0"]);
  // Two switches that read the same even with their addresses cannot be told apart.
  const alike = await outcomeOf([
    columnsOf("i:main", "ContactsPage"),
    columnsOf("i:twin", "ContactsPage"),
  ]);
  expect(alike.next, alike.summary).toMatchObject(
    leaves(
      "unaskable",
      "two places that can show the new fields of collection customers read the same and cannot be told apart; nothing was saved",
    ),
  );
});

test("a stale answer to either step does not resume: a moved head, a changed schema, and a collection of another name under the same key; a restart between the steps does", async () => {
  const list = [CUSTOMERS];
  const config = {
    collections: list,
    pages: [CONTACTS_PAGE],
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
  };
  const h = await fieldsHarness(config);
  const rows = await h.run();
  const places = await h.answer(rows, { value: { fields: PHONE_ROWS } });
  const answers = [
    [rows, { value: { fields: PHONE_ROWS } }],
    [places, { value: { places: ["p0"] } }],
  ] as const;
  // The building blocks or the schema changed since the question.
  for (const [asked, answer] of answers) {
    const state = asked.pending!.state as { fingerprint: Record<string, string> };
    const moved = {
      ...asked,
      pending: {
        ...asked.pending!,
        state: {
          ...state,
          fingerprint: { ...state.fingerprint, catalog: "0".repeat(32) },
        } as unknown as JsonValue,
      },
    };
    expect((await h.answer(moved, answer)).next).toMatchObject(stale("schema"));
  }
  // A restart between the two steps: another controller over the same basis takes the places answer from the question's state, and asks the classifier nothing.
  const restarted = await fieldsHarness(config);
  const saved = await restarted.answer(places, { value: { places: ["p0"] } });
  expect([saved.next, saved.summary]).toEqual([
    { kind: "done" },
    "Changed customers: added the fields phone, birthday (the list of ContactsPage: changed)",
  ]);
  expect(restarted.sent()).toEqual([]);
  expect(restarted.saves()).toEqual([
    {
      operation: "application-write",
      entries: [
        addFields("customers", PHONE, BIRTHDAY),
        {
          kind: "instance.update",
          id: "i:main",
          changes: {
            fills: { columns: listOf("name", "email", "phone", "birthday") },
            conflicts: "skip",
          },
        },
      ],
    },
  ]);
  // The candidate key names a collection by its position. Another collection under the key is not the one the form was asked for.
  list[0] = { ...CUSTOMERS, name: "clients" };
  for (const [asked, answer] of answers) {
    const outcome = await h.answer(asked, answer);
    expect(outcome.next, outcome.summary).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_QUESTION_STALE",
        repair: { params: { changed: "schema" } },
        message: expect.stringContaining(
          "the form was asked for collection customers, which is no longer the collection under its key",
        ),
      },
    });
  }
  list[0] = CUSTOMERS;
  // A kept answer for a key that is no target, and kept places that are not the read's, do not resume either.
  const state = places.pending!.state as Record<string, JsonValue>;
  const kept = (editFields: JsonValue) => ({
    ...places,
    pending: { ...places.pending!, state: { ...state, editFields } },
  });
  const fields = { collection: "customers", rows: { fields: PHONE_ROWS } };
  expect(
    (await h.answer(kept({ col0: fields, col7: fields }), { value: { places: ["p0"] } })).next,
  ).toMatchObject(stale("unreadable"));
  expect(
    (
      await h.answer(
        kept({ col0: { ...fields, rows: { fields: [{ name: "email", kind: "text" }] } } }),
        { value: { places: ["p0"] } },
      )
    ).next,
  ).toMatchObject(stale("unreadable"));
  expect((await h.answer(kept({}), { value: { places: ["p0"] } })).next).toMatchObject(
    stale("unreadable"),
  );
  // A saved head that moved since the question.
  (h.observed as { basis: unknown }).basis = {
    ...basis,
    snapshot: { ...basis.snapshot, revision: 4 },
  };
  for (const [asked, answer] of answers)
    expect((await h.answer(asked, answer)).next).toMatchObject(stale("head"));
  expect(h.mutate).not.toHaveBeenCalled();
});

test("cancel on either step ends the request with nothing changed and no handoff", async () => {
  for (const route of ["classifier-only", "classifier-then-agent"] as const) {
    const h = await fieldsHarness({
      pages: [CONTACTS_PAGE],
      rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
    });
    const rows = await h.run({ route });
    const places = await h.answer(rows, { value: { fields: PHONE_ROWS } }, { route });
    expect(placesOf(places).keys).toEqual(["p0"]);
    const before = h.sent().length;
    for (const asked of [rows, places]) {
      const cancelled = await h.answer(asked, { cancel: true }, { route });
      expect([cancelled.next, cancelled.summary], route).toEqual([
        { kind: "done", dropped: true },
        "Dropped the question; nothing was built",
      ]);
      expect(cancelled.pending).toBeUndefined();
    }
    // A typed "never mind" is the same cancel.
    const typed = await fieldsHarness({
      pages: [CONTACTS_PAGE],
      rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY, [/^q1$/u, "cancel"]],
    });
    const dropped = await typed.controller.run({
      ...input,
      route,
      message: "never mind",
      pending: { turnId: "classifier_fields", request: ADD_PHONE, pending: places.pending! },
    });
    expect(dropped.next, route).toEqual({ kind: "done", dropped: true });
    expect(h.sent()).toHaveLength(before);
    expect(h.mutate).not.toHaveBeenCalled();
    expect(typed.mutate).not.toHaveBeenCalled();
  }
});

// The save: entries per owner, merged to one per template instance and one per assembly.

/** A collection its CRUD assembly owns, with a derived list and two stored forms on part `main` and a stored list on a page outside the assembly. */
const onPart = { assembly: { id: "a:contacts", part: "main" } } as const;
const OWNED = collectionRow("customers", {
  owner: ASSEMBLY_OWNER,
  places: [
    columnsOf("i:main", "ContactsPage", { class: "assembly", ...onPart }),
    editFormOf("i:main", "ContactsPage", onPart),
    columnsOf("i:report", "ReportPage"),
    columnsOf("i:main", "ContactsPage", {
      address: "detail/fields",
      node: "c:detail",
      slot: "fields",
      source: "create-fields",
      ...onPart,
    }),
  ],
});
const OWNED_PAGES = [PART, { id: "i:report", name: "ReportPage" }];
const NEW_PARAMS = {
  fields: [...RECORDED_FIELDS, { name: "phone", type: "text" }, { name: "birthday", type: "date" }],
};
const NEW_COLUMNS = listOf("name", "email", "phone", "birthday");

test("an assembly's collection: the fields parameter, a chosen place on a part as an address fill in the same entry, and a place outside the assembly as its instance's update", async () => {
  const outcomes = (call: number) =>
    call === 1
      ? ({
          application: {
            entries: [
              { index: 0, outcome: "changed" },
              { index: 1, outcome: "unchanged" },
            ],
          },
        } as never)
      : undefined;
  const h = await fieldsHarness({
    collections: [OWNED],
    pages: OWNED_PAGES,
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
    result: (_request, call) => outcomes(call),
  });
  const places = await h.answer(await h.run(), { value: { fields: PHONE_ROWS } });
  expect(placesOf(places)).toEqual({
    keys: ["p1", "p2", "p3"],
    labels: [
      "the edit form of ContactsPage",
      "the list of ReportPage",
      "the create form of ContactsPage",
    ],
    on: ["p1", "p2", "p3"],
  });
  expect(places.pending!.question).toContain(
    "These places follow the collection and gain them with nothing more to save: the list of ContactsPage.",
  );
  // The create form is switched off.
  const saved = await h.answer(places, { value: { places: ["p1", "p2"] } });
  // The collection's write first, with the part's fill at its override address inside the same entry
  // and nothing for the place switched off: no fill, and no resolution for an address that does not conflict.
  expect(h.saves()).toEqual([
    {
      operation: "application-write",
      entries: [
        {
          kind: "assembly.update",
          id: "a:contacts",
          changes: {
            params: NEW_PARAMS,
            partFills: { main: { at: { "c:edit/fields": NEW_COLUMNS } } },
          },
        },
        {
          kind: "instance.update",
          id: "i:report",
          changes: { fills: { columns: NEW_COLUMNS }, conflicts: "skip" },
        },
      ],
    },
  ]);
  // The summary says each chosen place's outcome from the save result.
  expect([saved.next, saved.summary]).toEqual([
    { kind: "done" },
    "Changed customers: added the fields phone, birthday (the edit form of ContactsPage: changed, the list of ReportPage: already so)",
  ]);
  expect(traceOf(saved).interpretations).toEqual([
    fieldsSaid("customers", "phone", "birthday"),
    "  field phone: text",
    "  field birthday: date",
    "  shown in the edit form of ContactsPage",
    "  shown in the list of ReportPage",
    "  not added to the create form of ContactsPage",
  ]);
});

// Review of BACKLOG #6487: a recorded entry a source edit removed from the declaration, sent in
// the fields parameter, reads as a request to put it back, which an assembly update refuses.
test("an assembly's collection whose record still lists a field the declaration no longer holds: the fields parameter leaves it out", async () => {
  const h = await fieldsHarness({
    collections: [
      {
        ...OWNED,
        owner: { ...ASSEMBLY_OWNER, recorded: [...RECORDED_FIELDS, { name: "fax", type: "text" }] },
      },
    ],
    pages: OWNED_PAGES,
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
  });
  const places = await h.answer(await h.run(), { value: { fields: PHONE_ROWS } });
  await h.answer(places, { value: { places: ["p1", "p2"] } });
  expect(
    (h.saves()[0] as unknown as { entries: { changes: { params: unknown } }[] }).entries[0]!.changes
      .params,
  ).toEqual(NEW_PARAMS);
});

test("a collection's write never takes: its assembly's override conflicts are kept without asking the classifier, and a conflict that cannot be kept leaves the classifier", async () => {
  const conflict = (address: string, options: readonly string[]) =>
    refusedEntry("KST_ASSEMBLY_OVERRIDE_CONFLICT", 0, {
      part: "main",
      address,
      options: [...options],
    });
  const h = await fieldsHarness({
    collections: [OWNED],
    pages: OWNED_PAGES,
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
    result: (_request, call) =>
      call === 1
        ? conflict("c:detail/fields", ["keep", "take"])
        : call === 2
          ? conflict("c:list/rowActions", ["keep", "take"])
          : undefined,
  });
  const places = await h.answer(await h.run(), { value: { fields: PHONE_ROWS } });
  const before = h.sent().length;
  const saved = await h.answer(places, { value: { places: ["p1", "p2"] } });
  expect(saved.next, saved.summary).toEqual({ kind: "done" });
  // The same set is submitted again with keep at every address the host reported, and the classifier is asked nothing.
  expect(h.sent()).toHaveLength(before);
  const update = {
    params: NEW_PARAMS,
    partFills: { main: { at: { "c:edit/fields": NEW_COLUMNS } } },
  };
  const report = {
    kind: "instance.update",
    id: "i:report",
    changes: { fills: { columns: NEW_COLUMNS }, conflicts: "skip" },
  };
  expect(h.saves()).toEqual(
    [
      {},
      { resolutions: { "main:c:detail/fields": "keep" } },
      { resolutions: { "main:c:detail/fields": "keep", "main:c:list/rowActions": "keep" } },
    ].map((more) => ({
      operation: "application-write",
      entries: [
        { kind: "assembly.update", id: "a:contacts", changes: { ...update, ...more } },
        report,
      ],
    })),
  );
  expect(traceOf(saved).interpretations!.slice(-2)).toEqual([
    "main:c:detail/fields: keep",
    "main:c:list/rowActions: keep",
  ]);
  // A lone assembly update's conflict is kept the same way.
  const lone = await fieldsHarness({
    collections: [OWNED],
    pages: OWNED_PAGES,
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
    result: (_request, call) =>
      call === 1
        ? { ...conflict("c:detail/fields", ["keep", "take"]), application: undefined }
        : undefined,
  });
  const kept = await lone.answer(
    await lone.answer(await lone.run(), { value: { fields: PHONE_ROWS } }),
    { value: { places: [] } },
  );
  expect(kept.next, kept.summary).toEqual({ kind: "done" });
  expect(lone.saves()).toEqual([
    { operation: "catalog-assembly-update", id: "a:contacts", params: NEW_PARAMS },
    {
      operation: "catalog-assembly-update",
      id: "a:contacts",
      params: NEW_PARAMS,
      resolutions: { "main:c:detail/fields": "keep" },
    },
  ]);
  // A conflict that offers only take would discard an edit the request does not mention: nothing is taken.
  const gone = await fieldsHarness({
    collections: [OWNED],
    pages: OWNED_PAGES,
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
    result: () => conflict("c:gone/fields", ["take"]),
  });
  const left = await gone.through();
  expect(left.next, left.summary).toMatchObject(
    leaves(
      "unsupported-target",
      "adding fields to collection customers conflicts with an earlier edit of part main at c:gone/fields, which cannot be kept; nothing was saved",
    ),
  );
  expect(gone.mutate).toHaveBeenCalledTimes(1);
  // A host that reports a kept conflict again is not answered a third time.
  const repeated = await fieldsHarness({
    collections: [OWNED],
    pages: OWNED_PAGES,
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
    result: () => conflict("c:detail/fields", ["keep", "take"]),
  });
  expect((await repeated.through()).next).toMatchObject(
    fault("the host repeated a resolved conflict of fields of collection customers"),
  );
  expect(repeated.mutate).toHaveBeenCalledTimes(2);
});

test("a lone assembly update carries its part fills through an approval: Approve resubmits the same update with the confirmation", async () => {
  const h = await fieldsHarness({
    collections: [OWNED],
    pages: OWNED_PAGES,
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
    result: (request) =>
      request.confirmation !== undefined
        ? undefined
        : {
            status: "confirmation-required",
            savedBasis: undefined,
            confirmation: { ...ELEMENT_CONFIRMATION, operationId: "ti1_b3:assembly" } as never,
          },
  });
  const places = await h.answer(await h.run(), { value: { fields: PHONE_ROWS } });
  // Only the place on the part is chosen: one entry is left, which is its single operation.
  const asked = await h.answer(places, { value: { places: ["p1"] } });
  const update = {
    id: "a:contacts",
    params: NEW_PARAMS,
    partFills: { main: { at: { "c:edit/fields": NEW_COLUMNS } } },
  };
  expect(asked.pending).toMatchObject({
    question: "Approve this change?",
    form: { kind: "confirm", summary: "impact-gaps-relevant" },
    state: {
      format: 6,
      kind: "assembly-approval",
      operation: "catalog-assembly-update",
      assemblyMutation: update,
      confirmation: ELEMENT_CONFIRMATION,
    },
  });
  expect((asked.pending!.state as { assemblyMutation: unknown }).assemblyMutation).toEqual(update);
  const approved = await h.answer(asked, { confirm: true });
  expect([approved.next, approved.summary]).toEqual([{ kind: "done" }, "Saved after approval"]);
  expect(
    h.mutate.mock.calls.map(([, request]) => [
      request.operation,
      request.assemblyId,
      request.catalogChanges,
      request.confirmation,
    ]),
  ).toEqual([
    [
      "catalog-assembly-update",
      "a:contacts",
      { params: NEW_PARAMS, partFills: update.partFills },
      undefined,
    ],
    [
      "catalog-assembly-update",
      "a:contacts",
      { params: NEW_PARAMS, partFills: update.partFills },
      ELEMENT_CONFIRMATION,
    ],
  ]);
  // Reject saves nothing.
  expect((await h.answer(asked, { confirm: false })).summary).toBe("Rejected; nothing was saved");
  expect(h.mutate).toHaveBeenCalledTimes(2);
  // A set needs one approval, and Approve resubmits the set as it was submitted.
  const set = await fieldsHarness({
    collections: [OWNED],
    pages: OWNED_PAGES,
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
    result: (request) =>
      request.confirmation !== undefined
        ? undefined
        : {
            status: "confirmation-required",
            savedBasis: undefined,
            confirmation: { ...ELEMENT_CONFIRMATION, operationId: "ti1_b3:set" } as never,
          },
  });
  const gated = await set.through();
  expect(gated.pending!.state).toMatchObject({
    kind: "set-approval",
    interpretations: [
      fieldsSaid("customers", "phone", "birthday"),
      "  field phone: text",
      "  field birthday: date",
      "  shown in the edit form of ContactsPage",
      "  shown in the list of ReportPage",
      "  shown in the create form of ContactsPage",
    ],
  });
  expect((await set.answer(gated, { confirm: true })).next).toEqual({ kind: "done" });
  const [first, second] = set.saves() as unknown as { entries: unknown }[];
  expect(second!.entries).toEqual(first!.entries);
});

test("a Collection instance's collection: its fields slot is written as an object keyed by field name, the declared fields and the new ones", async () => {
  const instance = { id: "i:col", name: "Customers", item: "library:Collection" };
  const decl = [{ instance: "i:col", path: "src/customers.ts", name: "Customers", index: 0 }];
  // The record sorts its keys.
  const recorded = { email: { type: "text" }, name: { type: "text", required: true } };
  const collection = (more: Record<string, JsonValue> = recorded) =>
    collectionRow("customers", {
      owner: { kind: "instance", instance: "i:col", slot: "fields", recorded: more },
      places: [columnsOf("i:main", "ContactsPage")],
    });
  const h = await fieldsHarness({
    collections: [collection()],
    pages: [instance, CONTACTS_PAGE],
    owned: decl,
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
  });
  const saved = await h.through();
  expect([saved.next, saved.summary]).toEqual([
    { kind: "done" },
    "Changed customers: added the fields phone, birthday (the list of ContactsPage: changed)",
  ]);
  const fields = {
    kind: "literal",
    value: {
      name: { type: "text", required: true },
      email: { type: "text" },
      phone: { type: "text" },
      birthday: { type: "date" },
    },
  };
  expect(h.saves()).toEqual([
    {
      operation: "application-write",
      entries: [
        { kind: "instance.update", id: "i:col", changes: { fills: { fields } } },
        {
          kind: "instance.update",
          id: "i:main",
          changes: { fills: { columns: NEW_COLUMNS }, conflicts: "skip" },
        },
      ],
    },
  ]);
  // The object's key order is not part of the save: the host's adapter sorts a request's keys, so the
  // declared fields keep their source order and the new ones are saved in alphabetical order (the slow file reads that back).
  // With its place switched off the write is the instance's single update.
  const lone = await fieldsHarness({
    collections: [collection()],
    pages: [instance, CONTACTS_PAGE],
    owned: decl,
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
  });
  await lone.answer(await lone.answer(await lone.run(), { value: { fields: PHONE_ROWS } }), {
    value: { places: [] },
  });
  expect(lone.saves()).toEqual([
    { operation: "catalog-instance-update", id: "i:col", fills: { fields } },
  ]);
  // A recorded value that is not the declared fields cannot be written back as read: nothing is saved.
  const odd = await fieldsHarness({
    collections: [collection({ name: { type: "text" } })],
    pages: [instance, CONTACTS_PAGE],
    owned: decl,
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
  });
  expect((await odd.through()).next).toMatchObject(
    fault(
      "slot fields of template instance i:col does not record the fields collection customers declares; nothing was saved",
    ),
  );
  expect(odd.mutate).not.toHaveBeenCalled();
  // Nor can a fields parameter that records no list.
  const unlisted = await fieldsHarness({
    collections: [collectionRow("customers", { owner: { ...ASSEMBLY_OWNER, recorded: "name" } })],
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
  });
  expect((await unlisted.through()).next).toMatchObject(
    fault(
      "parameter fields of assembly a:contacts does not record a list of fields; nothing was saved",
    ),
  );
  expect(unlisted.mutate).not.toHaveBeenCalled();
});

test("places of one template instance are one entry: two under one root slot are written into one copy of its recorded fills, each at its address", async () => {
  const action = (key: string, ...fields: string[]) => ({
    key,
    item: "library:EditRecordAction",
    fills: { fields: listOf(...fields) },
  });
  const page = {
    ...CONTACTS_PAGE,
    fills: {
      titleField: { kind: "field-path", path: ["name"] },
      list: {
        kind: "child-template",
        key: "c:list",
        item: "library:RecordList",
        fills: {
          rowActions: {
            kind: "child-list",
            items: [action("c:new", "name"), action("c:edit", "name", "email")],
          },
        },
      },
    },
  };
  const create = columnsOf("i:main", "ContactsPage", {
    address: "list/rowActions[0]/fields",
    node: "c:new",
    slot: "fields",
    source: "create-fields",
    template: "library:EditRecordAction",
    entries: ["name"],
  });
  const collection = collectionRow("customers", {
    places: [create, editFormOf("i:main", "ContactsPage"), columnsOf("i:main", "ContactsPage")],
  });
  const h = await fieldsHarness({
    collections: [collection],
    pages: [page],
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
  });
  const saved = await h.through();
  expect([saved.next, saved.summary]).toEqual([
    { kind: "done" },
    "Changed customers: added the fields phone, birthday " +
      "(the create form of ContactsPage: changed, the edit form of ContactsPage: changed, the list of ContactsPage: changed)",
  ]);
  const filled = (key: string, ...fields: string[]) => ({
    key,
    template: { library: "EditRecordAction" },
    fills: { fields: listOf(...fields) },
  });
  expect(h.saves()).toEqual([
    {
      operation: "application-write",
      entries: [
        addFields("customers", PHONE, BIRTHDAY),
        {
          kind: "instance.update",
          id: "i:main",
          changes: {
            fills: {
              list: {
                kind: "child-template",
                key: "c:list",
                template: { library: "RecordList" },
                fills: {
                  rowActions: {
                    kind: "child-list",
                    items: [
                      filled("c:new", "name", "phone", "birthday"),
                      filled("c:edit", "name", "email", "phone", "birthday"),
                    ],
                  },
                },
              },
              columns: NEW_COLUMNS,
            },
            conflicts: "skip",
          },
        },
      ],
    },
  ]);
  // The instance is read once for the entry.
  expect(h.reads.mock.calls).toEqual([["i:main"]]);
  // A place whose address the instance does not record is not written anywhere else.
  const lost = await fieldsHarness({
    collections: [collectionRow("customers", { places: [editFormOf("i:main", "ContactsPage")] })],
    pages: [CONTACTS_PAGE],
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
  });
  expect((await lost.through()).next).toMatchObject(
    fault(
      "template instance i:main records no slot at list/rowActions[1]/fields; nothing was saved",
    ),
  );
  expect(lost.mutate).not.toHaveBeenCalled();
  // A place on an assembly's part cannot be written by an assembly that does not own the collection.
  const foreign = await fieldsHarness({
    collections: [
      collectionRow("customers", { places: [columnsOf("i:main", "ContactsPage", onPart)] }),
    ],
    pages: [PART],
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
  });
  expect((await foreign.through()).next).toMatchObject(
    fault(
      "the list of ContactsPage is on a part of assembly a:contacts, which does not own collection customers; nothing was saved",
    ),
  );
  expect(foreign.mutate).not.toHaveBeenCalled();
});

test("an instance read made for a chosen place that reports another head than the one observed is a stale head: nothing is submitted", async () => {
  const moved = {
    ...basis,
    snapshot: { ...basis.snapshot, head: { ...basis.snapshot.head, seq: 1 } },
  };
  const h = await fieldsHarness({
    pages: [CONTACTS_PAGE],
    rules: [PICK_CUSTOMERS, ...PHONE_AND_BIRTHDAY],
    readBasis: moved,
  });
  const places = await h.answer(await h.run(), { value: { fields: PHONE_ROWS } });
  expect(placesOf(places).on).toEqual(["p0"]);
  const outcome = await h.answer(places, { value: { places: ["p0"] } });
  expect(outcome.next, outcome.summary).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_QUESTION_STALE",
      message: expect.stringContaining("the saved head changed during the instance read"),
      repair: { params: { changed: "head" } },
    },
  });
  expect(outcome.pending).toBeUndefined();
  // The read was made for the chosen place, and the entry built from it was never submitted.
  expect(h.reads.mock.calls).toEqual([["i:main"]]);
  expect(h.mutate).not.toHaveBeenCalled();
});

test("the set's order: each collection's write, the places' instance updates, the other targets' catalog updates, then element edits", async () => {
  // The other target is listed before the page that holds the place.
  const other = { id: "i:other", name: "OrdersPage" };
  const h = await fieldsHarness({
    pages: [other, CONTACTS_PAGE],
    rules: [
      ...namedThings("two", COLLECTION_YES, /^edit-candidate-i:other$/u),
      ...PHONE_AND_BIRTHDAY,
      [/^i:other-edit-slot$/u, /^titleField \(/u],
      [/^i:other-edit-value/u, /email/u],
    ],
  });
  const saved = await h.through();
  expect(saved.next, saved.summary).toEqual({ kind: "done" });
  expect(h.saves()).toEqual([
    {
      operation: "application-write",
      entries: [
        addFields("customers", PHONE, BIRTHDAY),
        {
          kind: "instance.update",
          id: "i:main",
          changes: { fills: { columns: NEW_COLUMNS }, conflicts: "skip" },
        },
        {
          kind: "instance.update",
          id: "i:other",
          changes: { fills: { titleField: { kind: "field-path", path: ["email"] } } },
        },
      ],
    },
  ]);
  expect(saved.summary).toMatch(
    /^Changed customers: added the fields phone, birthday \(the list of ContactsPage: changed\); OrdersPage \(library:CollectionPage\) in src\/OrdersPage\.tsx: /u,
  );

  // A collection and an element: the write, then the element's edit, in one set.
  const element = await severalHarness(
    [
      [H1, 1],
      [/ask to add fields to the collection customers/u, 1],
      [/field called "phone"/u, 1],
    ],
    "two",
    {
      message: 'make the heading say "Go" and add a phone field to customers',
      collections: [collectionRow("customers")],
    },
  );
  const rows = await element.run();
  expect(rows.pending!.state).toMatchObject({
    kind: "collection-fields",
    step: "rows",
    target: "col0",
  });
  const confirm = await element.answer(rows, {
    value: { fields: [{ name: "phone", kind: "text" }] },
  });
  expect(confirm.pending!.form).toMatchObject({
    kind: "confirm",
    summary: "Adding the field phone to collection customers. No place lists its fields.",
  });
  const done = await element.answer(confirm, { confirm: true });
  expect([done.next, done.summary]).toEqual([
    { kind: "done" },
    `Changed customers: added the fields phone; ${H1_LABEL}: text: "Go"`,
  ]);
  expect(element.sets()).toEqual([
    [addFields("customers", PHONE), says(element.handle("<h1>"), "Go")],
  ]);
});

// ---------------------------------------------------------------------------------------------
// Page-aware targets: the page the user is on, joined to source facts by
// authored site, supplies the user's picks and what the page shows. The page input is built here as
// the host hands it to the classifier (`PageClassifierCandidatesV1`), with sites from these files' own facts.

const PAGE_FILES = [
  {
    path: "src/app.tsx",
    source: `import { createRouter } from "@solidjs/router";
import { lazy } from "solid-js";
import { AppNav } from "karst/catalog";
import { Orders } from "./orders";
import { Customers } from "./customers";
function Shell(props: { children?: any }) {
  return <div><AppNav items={[{ href: "/orders", label: "All orders" }, { href: "/customers", label: "Clients" }]} /><main>{props.children}</main></div>;
}
export const Router = createRouter({ routes: [{ component: Shell, children: [
  { path: "/orders", component: Orders },
  { path: "/customers", component: Customers },
  { path: "/reports", component: lazy(() => import("./reports")) },
] }] });
`,
  },
  {
    path: "src/info-card.tsx",
    source: `export function InfoCard(props: { title: string }) {
  return <section><h3>{props.title}</h3><p>Details</p></section>;
}
`,
  },
  {
    path: "src/orders.tsx",
    source: `import { InfoCard } from "./info-card";
export function Orders() {
  return <article>
    <h1>Orders</h1>
    <InfoCard title="Orders" />
    <InfoCard title="Customers" />
    <dialog><h2>Archive orders</h2></dialog>
    <footer>Order totals</footer>
  </article>;
}
`,
  },
  {
    path: "src/customers.tsx",
    source: `export function Customers() {
  return <article><h1>Customers</h1><footer>Customer totals</footer></article>;
}
`,
  },
  {
    path: "src/reports.tsx",
    source: `export default function Reports() {
  return <article><h1>Reports</h1><footer>Report totals</footer></article>;
}
`,
  },
];
const PAGE_VERSION = `b3:${"1".repeat(32)}` as const;
const PAGE_IMAGE = `b3:${"9".repeat(32)}` as const;
type PageAt = readonly [opening: string, nth?: number];
interface PageRow {
  readonly at: PageAt;
  readonly uses?: readonly PageAt[];
  readonly text: string;
  readonly inViewport?: boolean;
  /** A pick's part: the tag picked inside its element link's package rendering. */
  readonly part?: string;
}
/**
 * The page input the classifier receives for `/orders` (or `route`): rows and picks name elements by their
 * source's opening (and `nth` among equal ones), placed by `uses` innermost first; `mounted` are the
 * module-scope components with an instance on the page.
 */
async function pageOf(
  files: ElementFiles,
  page: {
    readonly snapshotId?: string;
    readonly route?: string;
    readonly rows?: readonly PageRow[];
    readonly picks?: readonly PageRow[];
    readonly mounted?: readonly (readonly [string, string])[];
    readonly reselect?: readonly number[];
    readonly incomplete?: readonly { readonly reason: string; readonly count: number }[];
    readonly automatic?: boolean;
    readonly head?: typeof basis.snapshot.head;
    /** Server rows: the promotion cursor the links were rendered at, and the running record's. */
    readonly serverCursor?: {
      readonly links: { readonly epoch: string; readonly seq: number };
      readonly running: { readonly epoch: string; readonly seq: number };
    };
  },
): Promise<ClassifierTurnPageV1> {
  const { semantic } = await elementFacts(files);
  const running = {
    kind: "project",
    versionId: PAGE_VERSION,
    ...(page.serverCursor === undefined
      ? { clientImageId: PAGE_IMAGE }
      : { serverCursor: page.serverCursor.links }),
  } as const;
  const site = ([opening, nth = 0]: PageAt) => {
    const row = semantic.rows.filter(
      (fact) => fact.row.kind === "element" && fact.source.startsWith(opening),
    )[nth];
    if (row === undefined) throw new Error(`no element ${opening}`);
    return row.address.ref;
  };
  const occurrence = (at: PageAt, kind: "intrinsic" | "component-use") => ({
    kind,
    basis: running,
    site: site(at),
  });
  const links = (row: PageRow) => [
    {
      role: "element" as const,
      occurrence: occurrence(row.at, /^<[a-z]/u.test(row.at[0]) ? "intrinsic" : "component-use"),
    },
    ...(row.uses ?? []).map((at, use) => ({
      role: "use" as const,
      use,
      occurrence: occurrence(at, "component-use"),
    })),
  ];
  const candidates = {
    snapshotId: page.snapshotId ?? "snap-orders",
    route: page.route ?? "/orders",
    title: "Orders",
    status: "ok",
    picks: (page.picks ?? []).map((pick, position) => ({
      position,
      text: pick.text,
      kind: "links" as const,
      links: links(pick),
      part: pick.part ?? null,
    })),
    rows: (page.rows ?? []).map((row) => ({
      text: row.text,
      inViewport: row.inViewport ?? true,
      links: links(row),
    })),
    components: (page.mounted ?? []).map(([modulePath, localName]) => ({
      declaration: { scope: "module" as const, modulePath, localName },
      basis: running,
    })),
    automatic: page.automatic ?? true,
    bases: [{ page: running, source: running }],
    incomplete: page.incomplete ?? [],
    evidence: "complete",
  };
  // The running release was accepted at the facts' head unless `head` says otherwise.
  return {
    validation: { reselect: page.reselect ?? [] },
    candidates,
    project: {
      versionId: PAGE_VERSION,
      clientImageId: PAGE_IMAGE,
      head: page.head ?? basis.snapshot.head,
      ...(page.serverCursor === undefined ? {} : { serverCursor: page.serverCursor.running }),
    },
  } as unknown as ClassifierTurnPageV1;
}
const ORDERS_MOUNTED = [
  ["src/app.tsx", "Shell"],
  ["src/orders.tsx", "Orders"],
  ["src/info-card.tsx", "InfoCard"],
] as const;
const ORDERS_ROWS: readonly PageRow[] = [
  { at: ["<h1>"], text: "Orders" },
  { at: ["<h3>"], uses: [["<InfoCard"]], text: "Orders" },
  { at: ["<h3>"], uses: [["<InfoCard", 1]], text: "Customers" },
  { at: ["<footer>"], text: "Order totals", inViewport: false },
];
const CUSTOMERS_PICK: PageRow = { at: ["<h3>"], uses: [["<InfoCard", 1]], text: "Customers" };

/** The option keys a question offered, in order. */
const offered = (
  h: {
    readonly requests: readonly Record<string, { readonly criteria?: Record<string, string> }>[];
  },
  id: string,
) => Object.keys(h.requests.find((questions) => id in questions)![id]!.criteria!);
/** The candidate key whose criterion in question `id` matches. */
const optionOf = (
  h: {
    readonly requests: readonly Record<string, { readonly criteria?: Record<string, string> }>[];
  },
  id: string,
  criterion: RegExp,
) =>
  Object.entries(h.requests.find((questions) => id in questions)![id]!.criteria!).find(([, text]) =>
    criterion.test(text),
  )![0];
const ORDERS_ROUND = ["edit-page", ...EDIT_ROUND_IDS.slice(1)];
const CUSTOMERS_CARD = /^JSX element <InfoCard> [^\n]*, the 2nd of 2 alike/u;

test("a part picked inside a use's package rendering takes property edits at the use and refuses any other change", async () => {
  const page = await pageOf(PAGE_FILES, {
    rows: ORDERS_ROWS,
    picks: [{ at: ["<InfoCard", 1], text: "Customers", part: "h3" }],
    mounted: ORDERS_MOUNTED,
  });
  // A color written at the use would color its whole rendering, not the picked part.
  const color = await elementEditHarness({
    files: PAGE_FILES,
    message: "make this green",
    changes: ["color"],
    picks: {
      "edit-page": "loaded",
      "edit-target-selected": CUSTOMERS_CARD,
      "edit-color-role": "background",
      "edit-color-hue": "green",
      "edit-color-shade": "mid",
    },
  });
  expect((await color.run({ page })).next).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
      repair: { params: { reason: "unsupported-target" } },
      message: expect.stringContaining(
        'the color change does not apply to the selected <h3> "Customers": it is a part inside the rendering of <InfoCard>',
      ),
    },
  });
  expect(color.mutate).not.toHaveBeenCalled();
  // A property of the use is how the part is configured: it is written.
  const label = await elementEditHarness({
    files: PAGE_FILES,
    message: 'make this say "Clients"',
    picks: {
      "edit-page": "loaded",
      "edit-target-selected": CUSTOMERS_CARD,
      "edit-label-site": /^The property title/u,
    },
  });
  expect((await label.run({ page })).next).toEqual({ kind: "done" });
  expect(label.edits()).toEqual([
    [
      "nf-edit",
      { operations: [property(label.handle('<InfoCard title="Customers"'), "title", "Clients")] },
      undefined,
    ],
  ]);
});

test("a pick supplies the target among its own source chain, never its look-alike; the classifier still reads the change and the page", async () => {
  const page = await pageOf(PAGE_FILES, {
    rows: ORDERS_ROWS,
    picks: [CUSTOMERS_PICK],
    mounted: ORDERS_MOUNTED,
  });
  const h = await elementEditHarness({
    files: PAGE_FILES,
    message: 'make this say "Clients"',
    picks: {
      "edit-page": "loaded",
      "edit-target-selected": CUSTOMERS_CARD,
      "edit-label-site": /^The property title/u,
    },
  });
  const outcome = await h.run({ page });
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    'Changed <InfoCard> in Orders (src/orders.tsx), the 2nd of 2 alike in source order: title: "Clients"',
  ]);
  // The pick's links alone: the shared <h3> and the Customers use. The Orders use, which renders the same <h3>, is not offered.
  const asked = h.requests.find((questions) => "edit-target-selected" in questions)!;
  expect(Object.values(asked["edit-target-selected"]!.criteria!)).toEqual([
    'JSX element <h3> in src/info-card.tsx inside component InfoCard, selected by the user on the page, shown on the page as "Orders" and 1 other text:\n<h3>{props.title}</h3>',
    'JSX element <InfoCard> in src/orders.tsx inside component Orders, the 2nd of 2 alike in source order, selected by the user on the page, shown on the page as "Customers":\n<InfoCard title="Customers" />',
    "None of these: the request asks to change something that is not listed",
  ]);
  // The page question rides in the same round as the target, with each route's menu label.
  expect(h.sent().slice(2)).toEqual([
    ["edit-target-selected", ...ORDERS_ROUND],
    ["edit-label-site"],
    ["review1-leftover", "review1-next"],
  ]);
  expect(Object.values(asked["edit-page"]!.criteria!)).toEqual([
    'The page the user is on: /orders, shown in the menu as "All orders", component Orders in src/orders.tsx. It is the page a request is about when it names no page',
    'The page /customers, shown in the menu as "Clients", component Customers in src/customers.tsx',
    "The page /reports",
    "A page not listed here",
  ]);
  expect(h.edits()).toEqual([
    [
      "nf-edit",
      { operations: [property(h.handle('<InfoCard title="Customers"'), "title", "Clients")] },
      undefined,
    ],
  ]);

  // The picked <h3> renders its text from a property: the existing refusal says so, and nothing else is tried.
  const shared = await elementEditHarness({
    files: PAGE_FILES,
    message: 'make this say "Clients"',
    picks: { "edit-page": "loaded", "edit-target-selected": /^JSX element <h3> /u },
  });
  expect((await shared.run({ page })).next).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
      repair: { params: { reason: "unsupported-target" } },
      message: expect.stringContaining(
        "the element <h3> in InfoCard (src/info-card.tsx): its content is not one literal text",
      ),
    },
  });
  expect(shared.mutate).not.toHaveBeenCalled();

  // "None" on the pick widens to what the page mounts, and then to the project.
  const widened = await elementEditHarness({
    files: PAGE_FILES,
    picks: { "edit-page": "loaded", "edit-target-on-page": /^JSX element <h1> in src\/orders/u },
  });
  expect((await widened.run({ page })).next).toEqual({ kind: "done" });
  expect(widened.sent().slice(2)).toEqual([
    ["edit-target-selected", ...ORDERS_ROUND],
    ["edit-target-on-page"],
    ["review1-leftover", "review1-next"],
  ]);
  expect(widened.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          {
            kind: "jsx.content.set",
            target: widened.handle("<h1>Orders"),
            content: text("Welcome home!"),
          },
        ],
      },
      undefined,
    ],
  ]);

  // A pick whose source the facts do not hold is selected again; nothing similar is asked or written.
  const moved = await pageOf(PAGE_FILES, {
    rows: ORDERS_ROWS,
    picks: [{ text: "Customers", at: ["<h3>"], uses: [["<InfoCard", 1]] }],
    mounted: ORDERS_MOUNTED,
  });
  const link = (
    moved.candidates.picks[0] as unknown as {
      links: { occurrence: { site: { siteId: string } } }[];
    }
  ).links[1]!;
  link.occurrence.site = { ...link.occurrence.site, siteId: "s999" };
  const stale = await elementEditHarness({ files: PAGE_FILES });
  expect((await stale.run({ page: moved })).next).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_PAGE_SELECTION_STALE",
      repair: { id: "reselect-page-element", params: { selections: [0] } },
    },
  });
  expect(stale.sent().slice(2)).toEqual([]);
  expect(stale.mutate).not.toHaveBeenCalled();
});

test("the page answer wins over an on-page guess: another page asks that page's source, a page not listed or not traversed asks the project", async () => {
  const page = await pageOf(PAGE_FILES, { rows: ORDERS_ROWS, mounted: ORDERS_MOUNTED });
  const message = 'on the Clients page make the totals say "Sum"';
  // The classifier is sure of the /orders footer on the page the user is on, and names /customers as the page.
  const ORDER_TOTALS = /^JSX element <footer> in src\/orders/u;
  const h = await elementEditHarness({
    files: PAGE_FILES,
    message,
    picks: {
      "edit-page": "r1",
      "edit-target-on-page": ORDER_TOTALS,
      "edit-target-page": /^JSX element <footer> in src\/customers/u,
    },
  });
  const outcome = await h.run({ page });
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    'Changed "Customer totals" <footer> in Customers (src/customers.tsx): text: "Sum"',
  ]);
  expect(h.sent().slice(2)).toEqual([
    ["edit-target-on-page", ...ORDERS_ROUND],
    ["edit-target-page"],
    ["review1-leftover", "review1-next"],
  ]);
  // The named page's source: its layout and its own elements, nothing of /orders or /reports.
  expect(
    Object.values(
      h.requests.find((questions) => "edit-target-page" in questions)!["edit-target-page"]!
        .criteria!,
    ).map((criterion) => criterion.split(":\n")[0]),
  ).toEqual(
    expect.arrayContaining([
      "JSX element <footer> in src/customers.tsx inside component Customers",
      "JSX element <AppNav> in src/app.tsx inside component Shell",
    ]),
  );
  expect(offered(h, "edit-target-page")).not.toContain(
    optionOf(h, "edit-target-on-page", ORDER_TOTALS),
  );
  expect(h.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          { kind: "jsx.content.set", target: h.handle("<footer>Customer"), content: text("Sum") },
        ],
      },
      undefined,
    ],
  ]);

  // The page's source is not fully traversed (a lazy route), or the page is not listed: the project-wide question follows.
  for (const named of ["r2", "none"]) {
    const wide = await elementEditHarness({
      files: PAGE_FILES,
      message: 'on the reports page make the totals say "Sum"',
      picks: {
        "edit-page": named,
        "edit-target-on-page": ORDER_TOTALS,
        "edit-target": /^JSX element <footer> in src\/reports/u,
      },
    });
    // A lazy route's render scope is unknown: the existing scope question asks before the save.
    const scoped = await wide.run({ page });
    expect(scoped.pending, named).toMatchObject({
      state: { kind: "element-scope", editPage: "snap-orders" },
    });
    expect(wide.sent().slice(2), named).toEqual([
      ["edit-target-on-page", ...ORDERS_ROUND],
      ["edit-target"],
      ["review1-leftover", "review1-next"],
    ]);
    expect((await wide.answer(scoped, { option: "all" }, { page })).next, named).toEqual({
      kind: "done",
    });
    expect(wide.edits(), named).toEqual([
      [
        "nf-edit",
        {
          operations: [
            {
              kind: "jsx.content.set",
              target: wide.handle("<footer>Report"),
              content: text("Sum"),
            },
          ],
          scope: "all",
        },
        undefined,
      ],
    ]);
  }
  // The page the user is on keeps the on-page answer.
  const here = await elementEditHarness({
    files: PAGE_FILES,
    message,
    picks: { "edit-page": "loaded", "edit-target-on-page": ORDER_TOTALS },
  });
  expect((await here.run({ page })).next).toEqual({ kind: "done" });
  expect(here.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          { kind: "jsx.content.set", target: here.handle("<footer>Order"), content: text("Sum") },
        ],
      },
      undefined,
    ],
  ]);
});

test("the on-page tier ranks rendered, in-view source first and keeps closed branches; a cut capture only ranks the project-wide question", async () => {
  const page = await pageOf(PAGE_FILES, { rows: ORDERS_ROWS, mounted: ORDERS_MOUNTED });
  const h = await elementEditHarness({
    files: PAGE_FILES,
    picks: { "edit-page": "loaded", "edit-target-on-page": /^JSX element <h2> /u },
  });
  expect((await h.run({ page })).next).toEqual({ kind: "done" });
  const label = (key: string) =>
    h.requests
      .find((questions) => "edit-target-on-page" in questions)!
      ["edit-target-on-page"]!.criteria![key]!.split(":\n")[0];
  // In view, then rendered out of view, then mounted and not rendered (the closed <dialog>); /customers and /reports are not mounted.
  expect(offered(h, "edit-target-on-page").map(label)).toEqual([
    'JSX element <h3> in src/info-card.tsx inside component InfoCard, shown on the page as "Orders" and 1 other text',
    'JSX element <h1> in src/orders.tsx inside component Orders, shown on the page as "Orders"',
    'JSX element <InfoCard> in src/orders.tsx inside component Orders, the 1st of 2 alike in source order, shown on the page as "Orders"',
    'JSX element <InfoCard> in src/orders.tsx inside component Orders, the 2nd of 2 alike in source order, shown on the page as "Customers"',
    'JSX element <footer> in src/orders.tsx inside component Orders, shown on the page as "Order totals"',
    "JSX element <div> in src/app.tsx inside component Shell",
    "JSX element <AppNav> in src/app.tsx inside component Shell",
    "JSX element <main> in src/app.tsx inside component Shell",
    "JSX element <section> in src/info-card.tsx inside component InfoCard",
    "JSX element <p> in src/info-card.tsx inside component InfoCard",
    "JSX element <article> in src/orders.tsx inside component Orders",
    "JSX element <dialog> in src/orders.tsx inside component Orders",
    "JSX element <h2> in src/orders.tsx inside component Orders",
    "None of these: the request asks to change something that is not listed",
  ]);
  expect(h.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          { kind: "jsx.content.set", target: h.handle("<h2>"), content: text("Welcome home!") },
        ],
      },
      undefined,
    ],
  ]);

  // A capture that cut rows may miss mounted source: no on-page tier; the project-wide question holds every element, page-ranked.
  // The request names the heading: a project-wide pick its words do not single out is the user's look-alike form.
  const cut = await elementEditHarness({
    files: PAGE_FILES,
    message: 'make the Customers heading say "Welcome home!"',
    picks: { "edit-page": "loaded", "edit-target": /^JSX element <h1> in src\/customers/u },
  });
  expect(
    (
      await cut.run({
        page: await pageOf(PAGE_FILES, {
          rows: ORDERS_ROWS,
          mounted: ORDERS_MOUNTED,
          incomplete: [{ reason: "elements-bound", count: 4 }],
        }),
      })
    ).next,
  ).toEqual({ kind: "done" });
  expect(cut.sent().slice(2)).toEqual([
    ["edit-target", ...ORDERS_ROUND],
    ["review1-leftover", "review1-next"],
  ]);
  const keys = offered(cut, "edit-target");
  expect(keys).toHaveLength(20);
  expect(keys.indexOf(optionOf(cut, "edit-target", /^JSX element <h3> /u))).toBe(0);
  // Page-ranked: the mounted <h2> before source not on the page that the request's words do not name.
  expect(keys.indexOf(optionOf(cut, "edit-target", /^JSX element <h2> /u))).toBeLessThan(
    keys.indexOf(optionOf(cut, "edit-target", /^JSX element <h1> in src\/reports/u)),
  );
  expect(cut.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          {
            kind: "jsx.content.set",
            target: cut.handle("<h1>Customers"),
            content: text("Welcome home!"),
          },
        ],
      },
      undefined,
    ],
  ]);
});

test("several targets on different pages are each the request's own: no page question and no page filter", async () => {
  const h = await elementEditHarness({
    files: PAGE_FILES,
    message: 'make both headings say "Go"',
    nouls: { "edit-several": 1 },
    picks: { "edit-count": "two", "edit-label-site": "content" },
    said: [
      [/the element "Orders" <h1> /u, 1],
      [/the element "Customers" <h1> /u, 1],
    ],
  });
  const outcome = await h.run({
    page: await pageOf(PAGE_FILES, { rows: ORDERS_ROWS, mounted: ORDERS_MOUNTED }),
  });
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    'Changed "Customers" <h1> in Customers (src/customers.tsx): text: "Go"; "Orders" <h1> in Orders (src/orders.tsx): text: "Go"',
  ]);
  expect(h.sent().flat()).not.toContain("edit-page");
  // Every element is a candidate, the ones on the page with what the page shows.
  expect(h.sent()[2]).toHaveLength(20);
  expect(h.requests[2]!["edit-candidate-e10"]!.instructions).toContain(
    'The thing: the element "Orders" <h1> in Orders (src/orders.tsx), shown on the page as "Orders", written as:',
  );
  expect(h.sets()).toEqual([
    [says(h.handle("<h1>Customers"), "Go"), says(h.handle("<h1>Orders"), "Go")],
  ]);
});

test("a container the user picked is never read out for a yes answer inside it", async () => {
  // "Make this blue and the Customers footer bigger" with the Orders <article> picked: yes on the
  // article, on its heading inside it and on the footer, and a count of two. Unpicked, the
  // article would drop and the heading and the footer would be saved; picked, the form is asked.
  const run = async (picked: boolean) => {
    const h = await elementEditHarness({
      files: PAGE_FILES,
      message: "make this blue and the Customers footer bigger",
      nouls: { "edit-several": 1 },
      picks: { "edit-count": "two" },
      said: [
        [/<article> in Orders \(src\/orders\.tsx\)/u, 0.9],
        [/the element "Orders" <h1> /u, 0.95],
        [/the element "Customer totals" <footer> /u, 0.95],
      ],
    });
    const page = await pageOf(PAGE_FILES, {
      rows: ORDERS_ROWS,
      mounted: ORDERS_MOUNTED,
      ...(picked ? { picks: [{ at: ["<article>"], text: "Orders" }] } : {}),
    });
    return { h, outcome: await h.run({ page }) };
  };
  const plain = await run(false);
  expect(plain.h.sent().flat()).toEqual(expect.arrayContaining(roundOf(keyOf(plain.h, /<h1>/u))));
  const { h, outcome } = await run(true);
  expect(switchesOf(outcome).labels).toEqual(
    expect.arrayContaining([expect.stringMatching(/<article>/u)]),
  );
  expect(h.sets()).toEqual([]);
});

test("a page tier's pick whose look-alike form the user declines widens to the project-wide question without the declined ones", async () => {
  const page = await pageOf(PAGE_FILES, { rows: ORDERS_ROWS, mounted: ORDERS_MOUNTED });
  const h = await elementEditHarness({
    files: PAGE_FILES,
    message: 'make the Orders heading say "Clients"',
    picks: {
      "edit-page": "loaded",
      "edit-target-on-page": CUSTOMERS_CARD,
      "edit-target": /^JSX element <h1> in src\/orders/u,
    },
  });
  // The on-page tier picks the Customers card; the request's words do not tell it from the other card.
  const asked = await h.run({ page });
  expect(asked.pending).toMatchObject({
    state: { kind: "edit-targets", decisions: { "edit-target-on-page": expect.any(String) } },
  });
  expect(switchesOf(asked).labels).toEqual([
    "<InfoCard> in Orders (src/orders.tsx), the 1st of 2 alike in source order",
    "<InfoCard> in Orders (src/orders.tsx), the 2nd of 2 alike in source order",
    "Something not listed",
  ]);
  const card = switchesOf(asked).key(
    "<InfoCard> in Orders (src/orders.tsx), the 2nd of 2 alike in source order",
  );
  // "Something not listed" declines the tier's pick: the project-wide question follows, without either card.
  const widened = await h.answer(asked, { value: { targets: ["not-listed"] } }, { page });
  expect([widened.next, widened.summary]).toEqual([
    { kind: "done" },
    'Changed "Orders" <h1> in Orders (src/orders.tsx): text: "Clients"',
  ]);
  expect(h.sent().slice(3)[0]).toEqual(["edit-target"]);
  expect(offered(h, "edit-target")).not.toContain(card);
  expect(h.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          { kind: "jsx.content.set", target: h.handle("<h1>Orders"), content: text("Clients") },
        ],
      },
      undefined,
    ],
  ]);
});

test("a question asked with a page resumes with that page, revalidated: after navigation it still applies, a changed pick is selected again, a lost page is sent again", async () => {
  const asking = await pageOf(PAGE_FILES, {
    rows: ORDERS_ROWS,
    picks: [CUSTOMERS_PICK],
    mounted: ORDERS_MOUNTED,
  });
  const elsewhere = await pageOf(PAGE_FILES, {
    snapshotId: "snap-customers",
    route: "/customers",
    rows: [],
    mounted: [
      ["src/app.tsx", "Shell"],
      ["src/customers.tsx", "Customers"],
    ],
  });
  const tie = { tie: [/^JSX element <h3> /u, CUSTOMERS_CARD] };
  const ask = async () => {
    const h = await elementEditHarness({
      files: PAGE_FILES,
      message: 'make this say "Clients"',
      picks: {
        "edit-page": "loaded",
        "edit-target-selected": tie,
        "edit-label-site": /^The property title/u,
        "edit-target-on-page": /^JSX element <h1> in src\/orders/u,
      },
    });
    const asked = await h.run({ page: asking });
    expect(asked.pending).toMatchObject({
      state: {
        kind: "edit-targets",
        editPage: "snap-orders",
        decisions: { "edit-target-selected": expect.any(Array) },
      },
    });
    return {
      h,
      asked,
      card: switchesOf(asked).key(
        "<InfoCard> in Orders (src/orders.tsx), the 2nd of 2 alike in source order",
      ),
    };
  };
  // The user moved to /customers and answers there: the question's own page is revalidated and still holds the pick.
  const moved = await ask();
  const revalidated = vi.fn(async (id: string) => (id === "snap-orders" ? asking : undefined));
  const done = await moved.h.answer(
    moved.asked,
    { value: { targets: [moved.card] } },
    { page: elsewhere, revalidatePage: revalidated },
  );
  expect([done.next, done.summary]).toEqual([
    { kind: "done" },
    'Changed <InfoCard> in Orders (src/orders.tsx), the 2nd of 2 alike in source order: title: "Clients"',
  ]);
  expect(revalidated).toHaveBeenCalledWith("snap-orders");
  expect(moved.h.edits()).toEqual([
    [
      "nf-edit",
      { operations: [property(moved.h.handle('<InfoCard title="Customers"'), "title", "Clients")] },
      undefined,
    ],
  ]);

  // "None of these" in the tied form widens past the pick to the page, without the declined two.
  const declined = await ask();
  const widened = await declined.h.answer(
    declined.asked,
    { value: { targets: ["not-listed"] } },
    { page: asking },
  );
  expect([widened.next, widened.summary]).toEqual([
    { kind: "done" },
    'Changed "Orders" <h1> in Orders (src/orders.tsx): text: "Clients"',
  ]);
  // The element settled on instead is asked its own questions, as after any declined tie.
  expect(declined.h.sent().slice(3)).toEqual([
    ["edit-target-on-page"],
    roundOf("e10"),
    ["review1-leftover", "review1-next"],
  ]);
  expect(offered(declined.h, "edit-target-on-page")).not.toContain(declined.card);
  expect(offered(declined.h, "edit-target-on-page")).not.toContain(
    optionOf(declined.h, "edit-target-selected", /^JSX element <h3> /u),
  );

  // A live update changed the picked source's basis: the pick is selected again, nothing is written.
  const updated = await ask();
  const changed = {
    ...asking,
    validation: { ...asking.validation, reselect: [0] },
  } as ClassifierTurnPageV1;
  for (const extra of [
    { page: changed },
    { page: elsewhere, revalidatePage: async () => changed },
  ]) {
    const outcome = await updated.h.answer(
      updated.asked,
      { value: { targets: [updated.card] } },
      extra,
    );
    expect(outcome.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_PAGE_SELECTION_STALE",
        repair: { id: "reselect-page-element", params: { selections: [0] } },
      },
    });
  }
  // The conversation no longer keeps the question's page.
  const lost = await updated.h.answer(
    updated.asked,
    { value: { targets: [updated.card] } },
    { page: elsewhere, revalidatePage: async () => undefined },
  );
  expect(lost.next).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_PAGE_SNAPSHOT_UNAVAILABLE",
      repair: { id: "use-page-snapshot", params: { snapshotId: "snap-orders" } },
    },
  });
  expect(updated.h.mutate).not.toHaveBeenCalled();
});
test("a page served from another saved head joins no project source: its pick is selected again and its rows are not used", async () => {
  // A save inserted <p> before <h3> in InfoCard and is not served yet: the page's <h3> site id now names the <p>.
  const saved = PAGE_FILES.map((file) =>
    file.path !== "src/info-card.tsx"
      ? file
      : {
          ...file,
          source:
            "export function InfoCard(props: { title: string }) {\n  return <section><p>Note</p><h3>{props.title}</h3><p>Details</p></section>;\n}\n",
        },
  );
  const site = async (files: ElementFiles, opening: string) =>
    (await elementFacts(files)).semantic.rows.find(
      (fact) => fact.row.kind === "element" && fact.source.startsWith(opening),
    )!.address.ref;
  expect(await site(saved, "<p>Note")).toEqual(await site(PAGE_FILES, "<h3>"));
  const older = { ...basis.snapshot.head, seq: basis.snapshot.head.seq + 1 };
  const page = await pageOf(PAGE_FILES, {
    rows: ORDERS_ROWS,
    picks: [CUSTOMERS_PICK],
    mounted: ORDERS_MOUNTED,
    head: older,
  });
  const h = await elementEditHarness({ files: saved, message: 'make this say "Clients"' });
  expect((await h.run({ page })).next).toMatchObject({
    kind: "refused",
    diagnostic: { code: "KST_PAGE_SELECTION_STALE", repair: { params: { selections: [0] } } },
  });
  expect(h.sent().slice(2)).toEqual([]);
  // Without a pick the rows go unused: no on-page tier, no page marks in the project-wide question.
  const rows = await elementEditHarness({
    files: saved,
    message: 'make the Orders heading say "Welcome home!"',
    picks: { "edit-page": "loaded", "edit-target": /^JSX element <h1> in src\/orders/u },
  });
  expect(
    (
      await rows.run({
        page: await pageOf(PAGE_FILES, { rows: ORDERS_ROWS, mounted: ORDERS_MOUNTED, head: older }),
      })
    ).next,
  ).toEqual({ kind: "done" });
  expect(rows.sent()[2]![0]).toBe("edit-target");
  expect(Object.values(rows.requests[2]!["edit-target"]!.criteria!).join("\n")).not.toContain(
    "on the page",
  );
  expect(rows.mutate).toHaveBeenCalledTimes(1);
  // No running release is known: the same.
  const unknown = {
    ...(await pageOf(PAGE_FILES, {
      rows: ORDERS_ROWS,
      picks: [CUSTOMERS_PICK],
      mounted: ORDERS_MOUNTED,
    })),
    project: undefined,
  };
  expect(
    (await (await elementEditHarness({ files: PAGE_FILES })).run({ page: unknown })).next,
  ).toMatchObject({ kind: "refused", diagnostic: { code: "KST_PAGE_SELECTION_STALE" } });
});

test("a server row rendered at another promotion cursor joins no project source, though the release and head match", async () => {
  // A server-only edit keeps the release; its promotion moved the cursor the running record serves.
  const rendered = { epoch: "epoch-1", seq: 3 };
  const moved = await pageOf(PAGE_FILES, {
    rows: ORDERS_ROWS,
    picks: [CUSTOMERS_PICK],
    mounted: ORDERS_MOUNTED,
    serverCursor: { links: rendered, running: { epoch: "epoch-1", seq: 4 } },
  });
  const h = await elementEditHarness({ files: PAGE_FILES, message: 'make this say "Clients"' });
  expect((await h.run({ page: moved })).next).toMatchObject({
    kind: "refused",
    diagnostic: { code: "KST_PAGE_SELECTION_STALE", repair: { params: { selections: [0] } } },
  });
  expect(h.sent().slice(2)).toEqual([]);
  expect(h.mutate).not.toHaveBeenCalled();
  // The same cursor joins: the pick supplies the target.
  const current = await pageOf(PAGE_FILES, {
    rows: ORDERS_ROWS,
    picks: [CUSTOMERS_PICK],
    mounted: ORDERS_MOUNTED,
    serverCursor: { links: rendered, running: rendered },
  });
  const joined = await elementEditHarness({
    files: PAGE_FILES,
    message: 'make this say "Clients"',
    picks: {
      "edit-page": "loaded",
      "edit-target-selected": CUSTOMERS_CARD,
      "edit-label-site": /^The property title/u,
    },
  });
  expect((await joined.run({ page: current })).next).toEqual({ kind: "done" });
  expect(joined.sent()[2]![0]).toBe("edit-target-selected");
});

test("a pick stays first whatever page the answer names, and a tied page answer drops only the on-page tier", async () => {
  const page = await pageOf(PAGE_FILES, {
    rows: ORDERS_ROWS,
    picks: [CUSTOMERS_PICK],
    mounted: ORDERS_MOUNTED,
  });
  const message = 'rename this card like on the Customers page to "Clients"';
  const h = await elementEditHarness({
    files: PAGE_FILES,
    message,
    picks: {
      "edit-page": "r1",
      "edit-target-selected": CUSTOMERS_CARD,
      "edit-label-site": /^The property title/u,
    },
  });
  expect((await h.run({ page })).next).toEqual({ kind: "done" });
  expect(h.sent().slice(2)).toEqual([
    ["edit-target-selected", ...ORDERS_ROUND],
    ["edit-label-site"],
    ["review1-leftover", "review1-next"],
  ]);
  expect(h.edits()).toEqual([
    [
      "nf-edit",
      { operations: [property(h.handle('<InfoCard title="Customers"'), "title", "Clients")] },
      undefined,
    ],
  ]);
  // An unclear relation between the pick and the request is the user's: the tied form holds the pick's links alone.
  const unclear = await elementEditHarness({
    files: PAGE_FILES,
    message,
    picks: {
      "edit-page": "r1",
      "edit-target-selected": { tie: [/^JSX element <h3> /u, CUSTOMERS_CARD] },
    },
  });
  const form = await unclear.run({ page });
  expect(switchesOf(form).labels).toEqual([
    "<h3> in InfoCard (src/info-card.tsx)",
    "<InfoCard> in Orders (src/orders.tsx), the 2nd of 2 alike in source order",
    "Something not listed",
  ]);
  // "None" on the pick goes to the named page, never to the page the user is on.
  const named = await elementEditHarness({
    files: PAGE_FILES,
    message,
    picks: { "edit-page": "r1", "edit-target-page": /^JSX element <h1> in src\/customers/u },
  });
  expect((await named.run({ page })).next).toEqual({ kind: "done" });
  expect(named.sent().slice(2)).toEqual([
    ["edit-target-selected", ...ORDERS_ROUND],
    ["edit-target-page"],
    ["review1-leftover", "review1-next"],
  ]);

  // A tie between the page the user is on and another page: the on-page tier is skipped, the project-wide question follows.
  const tied = await elementEditHarness({
    files: PAGE_FILES,
    message: 'make the Customer totals say "Sum"',
    picks: {
      "edit-page": { tie: [/^The page the user is on/u, /^The page \/customers/u] },
      "edit-target": /^JSX element <footer> in src\/customers/u,
    },
  });
  expect(
    (
      await tied.run({
        page: await pageOf(PAGE_FILES, { rows: ORDERS_ROWS, mounted: ORDERS_MOUNTED }),
      })
    ).next,
  ).toEqual({ kind: "done" });
  expect(tied.sent().slice(2)).toEqual([
    ["edit-target-on-page", ...ORDERS_ROUND],
    ["edit-target"],
    ["review1-leftover", "review1-next"],
  ]);
  expect(tied.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          {
            kind: "jsx.content.set",
            target: tied.handle("<footer>Customer"),
            content: text("Sum"),
          },
        ],
      },
      undefined,
    ],
  ]);
});

test("a capture that holds only picks, or has unresolved nodes, is no complete page: picks first, then the project", async () => {
  for (const capture of [
    { automatic: false },
    {
      rows: ORDERS_ROWS,
      mounted: ORDERS_MOUNTED,
      incomplete: [{ reason: "unresolved-node", count: 1 }],
    },
  ]) {
    const page = await pageOf(PAGE_FILES, { picks: [CUSTOMERS_PICK], ...capture });
    const h = await elementEditHarness({
      files: PAGE_FILES,
      message: 'make the Customers heading say "Welcome home!"',
      picks: { "edit-page": "loaded", "edit-target": /^JSX element <h1> in src\/customers/u },
    });
    expect((await h.run({ page })).next).toEqual({ kind: "done" });
    expect(h.sent().slice(2)).toEqual([
      ["edit-target-selected", ...ORDERS_ROUND],
      ["edit-target"],
      ["review1-leftover", "review1-next"],
    ]);
  }
});

test("a request with a Router table and no page context asks the page beside the target, without a page the user is on", async () => {
  const h = await elementEditHarness({
    files: PAGE_FILES,
    message: 'on the Clients page make the totals say "Sum"',
    picks: { "edit-page": "r1", "edit-target-page": /^JSX element <footer> in src\/customers/u },
  });
  expect((await h.run()).next).toEqual({ kind: "done" });
  expect(h.sent().slice(2)).toEqual([
    ["edit-target", ...ORDERS_ROUND],
    ["edit-target-page"],
    ["review1-leftover", "review1-next"],
  ]);
  expect(offered(h, "edit-page")).toEqual(["r0", "r1", "r2", "none"]);
  expect(h.requests[2]!["edit-page"]!.criteria!.none).toBe(
    "No listed page: the request names a page not listed, or names no page",
  );
  // A pick of the project-wide question asked first stands: a page answer that names another page
  // asks no narrower tier over candidates it already answered. The answers recorded live for
  // 'make the Team tasks heading say "Sprint board"' (c-5), whose heading is on another page.
  const wide = await elementEditHarness({
    files: PAGE_FILES,
    message: 'make the Order totals say "Sum"',
    picks: {
      "edit-target": {
        weights: [
          [/^JSX element <footer> in src\/orders/u, 0.97],
          ["none", 0.01],
        ],
      },
      "edit-page": {
        weights: [
          ["r1", 0.65],
          ["none", 0.33],
        ],
      },
      "edit-target-page": {
        weights: [
          [/^JSX element <h1> in src\/customers/u, 0.85],
          ["none", 0.14],
        ],
      },
    },
  });
  expect((await wide.run()).next).toEqual({ kind: "done" });
  expect(wide.sent().slice(2)).toEqual([
    ["edit-target", ...ORDERS_ROUND],
    ["review1-leftover", "review1-next"],
  ]);
  expect(wide.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          { kind: "jsx.content.set", target: wide.handle("<footer>Order"), content: text("Sum") },
        ],
      },
      undefined,
    ],
  ]);
  // 250 template instances leave the project-wide question room for four elements, the best
  // word matches: the Customers heading is cut. A pick off the named page then asks that
  // page's tier; a different pick there is the user's form of both, and its "none" keeps the pick.
  const cut = (page: string, wanted: RegExp, onPage: ScriptedPick, message: string) =>
    elementEditHarness({
      files: PAGE_FILES,
      instances: 250,
      message,
      picks: { "edit-page": page, "edit-target": wanted, "edit-target-page": onPage },
    });
  const ORDER_TOTALS = /^JSX element <footer> in src\/orders/u;
  const CUSTOMERS_HEADING = /^JSX element <h1> in src\/customers/u;
  const differ = await cut(
    "r1",
    ORDER_TOTALS,
    CUSTOMERS_HEADING,
    'make the Order totals say "Sum"',
  );
  const both = await differ.run();
  expect(criteriaOf(differ, "edit-target").some((row) => CUSTOMERS_HEADING.test(row))).toBe(false);
  expect(differ.sent().slice(2)).toEqual([["edit-target", ...ORDERS_ROUND], ["edit-target-page"]]);
  expect(switchesOf(both)).toMatchObject({
    labels: [
      '"Customers" <h1> in Customers (src/customers.tsx)',
      '"Order totals" <footer> in Orders (src/orders.tsx)',
      "Something not listed",
    ],
    on: [],
  });
  expect(differ.mutate).not.toHaveBeenCalled();
  const none = await cut("r1", ORDER_TOTALS, "none", 'make the Order totals say "Sum"');
  expect((await none.run()).summary).toBe(
    'Changed "Order totals" <footer> in Orders (src/orders.tsx): text: "Sum"',
  );
  expect(none.sent().flat()).toContain("edit-target-page");
  // A pick on the named page stands without that page's tier.
  const on = await cut(
    "r1",
    /^JSX element <footer> in src\/customers/u,
    CUSTOMERS_HEADING,
    'make the Customer totals say "Sum"',
  );
  expect((await on.run()).summary).toBe(
    'Changed "Customer totals" <footer> in Customers (src/customers.tsx): text: "Sum"',
  );
  expect(on.sent().flat()).not.toContain("edit-target-page");
  expect(h.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          { kind: "jsx.content.set", target: h.handle("<footer>Customer"), content: text("Sum") },
        ],
      },
      undefined,
    ],
  ]);
});

test("a tied target form carries the page occurrences of its options that the page joined, for the panel to highlight", async () => {
  const { semantic } = await elementFacts(PAGE_FILES);
  const use = (opening: string) => ({
    kind: "component-use",
    basis: { kind: "project", versionId: PAGE_VERSION, clientImageId: PAGE_IMAGE },
    site: semantic.rows.find(
      (fact) => fact.row.kind === "element" && fact.source.startsWith(opening),
    )!.address.ref,
  });
  const ORDERS_CARD = /^JSX element <InfoCard> [^\n]*, the 1st of 2 alike/u;
  const h = await elementEditHarness({
    files: PAGE_FILES,
    picks: { "edit-page": "loaded", "edit-target-on-page": { tie: [ORDERS_CARD, CUSTOMERS_CARD] } },
  });
  const asked = await h.run({
    page: await pageOf(PAGE_FILES, { rows: ORDERS_ROWS, mounted: ORDERS_MOUNTED }),
  });
  const { key } = switchesOf(asked);
  expect(asked.pending!.pageTargets).toEqual([
    {
      key: key("<InfoCard> in Orders (src/orders.tsx), the 1st of 2 alike in source order"),
      occurrences: [use('<InfoCard title="Orders"')],
    },
    {
      key: key("<InfoCard> in Orders (src/orders.tsx), the 2nd of 2 alike in source order"),
      occurrences: [use('<InfoCard title="Customers"')],
    },
  ]);
  expect(ownHelmClassifierPendingV2(JSON.parse(JSON.stringify(asked.pending)))).toEqual(
    JSON.parse(JSON.stringify(asked.pending)),
  );

  // A project-wide option the page does not show has none.
  const CUSTOMERS_H1 = /^JSX element <h1> in src\/customers/u;
  const cut = {
    rows: ORDERS_ROWS,
    mounted: ORDERS_MOUNTED,
    incomplete: [{ reason: "elements-bound", count: 4 }],
  };
  const wide = await elementEditHarness({
    files: PAGE_FILES,
    picks: { "edit-page": "loaded", "edit-target": { tie: [CUSTOMERS_CARD, CUSTOMERS_H1] } },
  });
  const mixed = await wide.run({ page: await pageOf(PAGE_FILES, cut) });
  expect(mixed.pending!.pageTargets).toEqual([
    {
      key: switchesOf(mixed).key(
        "<InfoCard> in Orders (src/orders.tsx), the 2nd of 2 alike in source order",
      ),
      occurrences: [use('<InfoCard title="Customers"')],
    },
  ]);
  // A page served from another head joins nothing, so the form has no page targets.
  const stale = await elementEditHarness({
    files: PAGE_FILES,
    picks: { "edit-page": "loaded", "edit-target": { tie: [CUSTOMERS_CARD, CUSTOMERS_H1] } },
  });
  const unjoined = await stale.run({
    page: await pageOf(PAGE_FILES, {
      ...cut,
      head: { ...basis.snapshot.head, seq: basis.snapshot.head.seq + 1 },
    }),
  });
  expect(unjoined.pending!.form.kind).toBe("input");
  expect(unjoined.pending).not.toHaveProperty("pageTargets");
});

test("a move's destination follows the page tiers: a picked element it can go into is asked first, and a picked one it cannot is listed with why and refuses", async () => {
  const FOOTER = { at: ["<footer>"], text: "Order totals" } as const;
  const page = await pageOf(PAGE_FILES, {
    rows: ORDERS_ROWS,
    mounted: ORDERS_MOUNTED,
    picks: [
      FOOTER,
      { at: ["<dialog>"], text: "Archive orders" },
      { at: ['<InfoCard title="Orders"'], text: "Orders" },
    ],
  });
  const moving = (into: RegExp) =>
    elementEditHarness({
      files: PAGE_FILES,
      changes: ["move"],
      message: "move this into that",
      picks: {
        "edit-page": "loaded",
        "edit-target-selected": /^JSX element <footer> /u,
        "edit-move-position": "elsewhere",
        "edit-move-into-selected": into,
        "edit-move-at": "last",
      },
    });
  const h = await moving(/^JSX element <dialog> /u);
  const outcome = await h.run({ page });
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    `Changed "Order totals" <footer> in Orders (src/orders.tsx): moved into "Archive orders" <dialog> in Orders (src/orders.tsx), at its end. ${FRESH}`,
  ]);
  // The picks' tier alone was asked: the footer itself is no place, and the project's own component is listed with why.
  expect(h.sent().flat()).not.toContain("edit-move-into");
  const into = Object.values(
    h.requests.find((questions) => "edit-move-into-selected" in questions)![
      "edit-move-into-selected"
    ]!.criteria!,
  );
  expect(into).toEqual([
    expect.stringMatching(/^JSX element <dialog> /u),
    expect.stringMatching(
      /^<InfoCard> in Orders \(src\/orders\.tsx\)[^\n]*, which the element cannot go into \(/u,
    ),
    "None of these: the element goes into something not listed",
  ]);
  expect(h.edits()).toEqual([
    [
      "nf-edit",
      {
        operations: [
          {
            kind: "jsx.move",
            target: h.handle("<footer"),
            parent: h.handle("<dialog"),
            placement: { kind: "last" },
          },
        ],
      },
      undefined,
    ],
  ]);
  const refused = await moving(/^<InfoCard> /u);
  expect((await refused.run({ page })).next).toMatchObject(
    leaves("unsupported-target", "it cannot go into <InfoCard> in Orders (src/orders.tsx)"),
  );
  expect([refused.checks, refused.mutate.mock.calls]).toEqual([[], []]);
});

test("a pick classifier cannot change, or cannot read, ends the request with why", async () => {
  // A module this target does not write: the pick keeps its own option, and choosing it refuses.
  const files = [
    {
      path: "src/app.tsx",
      source: `import { Badge } from "../lib/badge";\nexport function App() { return <main><h1>Hi</h1><Badge /></main>; }\n`,
    },
    { path: "lib/badge.tsx", source: `export function Badge() { return <span>New</span>; }\n` },
  ];
  const page = await pageOf(files, {
    picks: [{ at: ["<span>"], uses: [["<Badge"]], text: "New" }],
    mounted: [
      ["src/app.tsx", "App"],
      ["lib/badge.tsx", "Badge"],
    ],
  });
  const h = await elementEditHarness({
    files,
    picks: { "edit-page": "loaded", "edit-target-selected": /^JSX element <span> /u },
  });
  expect((await h.run({ page })).next).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
      repair: { params: { reason: "unsupported-target" } },
      message: expect.stringContaining(
        "the selected element <span> in lib/badge.tsx cannot be changed: this target cannot write lib/badge.tsx",
      ),
    },
  });
  expect(h.requests[2]!["edit-target-selected"]!.criteria!.x0).toBe(
    "JSX element <span> in lib/badge.tsx inside component Badge, selected by the user on the page, which the classifier cannot change (this target cannot write lib/badge.tsx):\n<span>New</span>",
  );
  expect(h.mutate).not.toHaveBeenCalled();
  // Without element facts a pick cannot be joined: the request ends rather than going on without it.
  const blind = await elementEditHarness({ files: PAGE_FILES, noElementFacts: true, instances: 1 });
  expect(
    (
      await blind.run({
        page: await pageOf(PAGE_FILES, { picks: [CUSTOMERS_PICK], mounted: ORDERS_MOUNTED }),
      })
    ).next,
  ).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
      message: expect.stringContaining("the selected element's source cannot be read"),
    },
  });
  expect(blind.mutate).not.toHaveBeenCalled();
});

// ---------------------------------------------------------------------------------------------
// Scope through the application projection: the
// classifier is asked which scope nodes the request is about, beside `edit-several`, and the target
// is first asked among what those nodes reach. The graph is derived from the same files as the facts.

const SCOPE_MARKER = instanceMarker({
  id: "i:owned",
  item: "library:Banner",
  version: `v:${"a".repeat(32)}`,
  seal: `b3:${"b".repeat(32)}`,
  fills: {},
});
/**
 * Five pages under one layout and two collections: a screen that calls a native query and a lowercase
 * JSX helper (`/tasks`), a page whose table reads its collection through a hook (`/notes`), a home
 * page whose plain server function `find`s tasks, a page with a computed `Dynamic` component, and a generated page
 * (`i:owned`) that lists rows of a computed collection and links by a computed href.
 */
const SCOPE_FILES = [
  {
    path: "src/schema.ts",
    source: `import { collection } from "karst/db";
export const Tasks = collection("tasks", { title: { type: "text", required: true }, done: { type: "boolean" } });
export const Notes = collection("notes", { body: { type: "text" } });
`,
  },
  {
    path: "src/router.ts",
    source: `import { createRouter, defineRoutes } from "@solidjs/router";
import { Home } from "./home";
import { TaskPage } from "./tasks";
import { NotePage } from "./notes";
import { PanelPage } from "./panel";
import { TaskBoard } from "./board";
import { Layout } from "./layout";
export const routes = defineRoutes([{ component: Layout, children: [{ path: "/", component: Home }, { path: "/tasks", component: TaskPage },
  { path: "/notes", component: NotePage }, { path: "/panel", component: PanelPage }, { path: "/board", component: TaskBoard }] }]);
export const Router = createRouter({ routes });
`,
  },
  {
    path: "src/app.tsx",
    source: `import { Router } from "./router";
export function App() { return <Router />; }
`,
  },
  {
    path: "src/layout.tsx",
    source: `import { AppNav } from "karst/catalog";
export function Layout(props: { children?: any }) {
  return <div><AppNav title="App" items={[{ label: "Home", href: "/" }, { label: "To do", href: "/tasks" }]} currentPath={() => "/"} />{props.children}</div>;
}
`,
  },
  {
    path: "src/home.tsx",
    source: `import { Stats } from "./stats";
export function Home() { return <main><h1>Welcome</h1><Stats /></main>; }
`,
  },
  {
    path: "src/stats.tsx",
    source: `import { find } from "karst/db";
export async function openTasks() { "use server"; return find({ collection: "tasks" }); }
export function Stats() { void openTasks(); return <p>Open tasks</p>; }
`,
  },
  {
    path: "src/tasks.tsx",
    source: `import { find } from "karst/db";
import { query, createAsync } from "@solidjs/router";
export const loadTasks = query(async () => { "use server"; return find({ collection: "tasks" }); }, "tasks");
function badge(label: string) { return <span class="badge">{label}</span>; }
export function TaskPage() { const tasks = createAsync(() => loadTasks()); void tasks; return <section>{badge("new")}<button>Add task</button></section>; }
`,
  },
  {
    path: "src/notes.tsx",
    source: `import { find } from "karst/db";
import { query, createAsync } from "@solidjs/router";
export const loadNotes = query(async () => { "use server"; return find({ collection: "notes" }); }, "notes");
export function useNotes() { return createAsync(() => loadNotes()); }
export function NoteTable() { const notes = useNotes(); void notes; return <table><caption>Notes</caption></table>; }
export function NotePage() { return <article><h2>All notes</h2><NoteTable /></article>; }
`,
  },
  {
    path: "src/panel.tsx",
    source: `import { Dynamic } from "@solidjs/web";
export function PanelPage(props: { view?: any }) { return <div><Dynamic component={props.view} /><b>Panel</b></div>; }
`,
  },
  {
    path: "src/board.tsx",
    source: `import { find } from "karst/db";
import { query, createAsync } from "@solidjs/router";
export const loadRows = query(async (name: string) => { "use server"; return find({ collection: name }); }, "rows");
${SCOPE_MARKER}
export function TaskBoard() { const rows = createAsync(() => loadRows("tasks")); const id = "1"; return <main><ul>{String(rows())}</ul><a href={"/tasks/" + id}>Open</a></main>; }
`,
  },
];
/** The scope questions' ids, in graph order. */
const SCOPE_IDS = [
  "scope:route:/",
  "scope:route:/board",
  "scope:route:/notes",
  "scope:route:/panel",
  "scope:route:/tasks",
  "scope:decl:layout#Layout",
  "scope:collection:notes",
  "scope:collection:tasks",
];
/** A project edit over `SCOPE_FILES` whose host reads the graph; `about` are the scope nodes classifier answers yes for, by their instructions. */
const scopeHarness = (
  about: readonly RegExp[],
  more: Parameters<typeof elementEditHarness>[0] = {},
) =>
  elementEditHarness({
    files: SCOPE_FILES,
    owned: ["<main><ul>"],
    ownedName: "TaskBoard",
    graph: "derive",
    message: 'rename it to "Go"',
    ...more,
    said: [...about.map((pattern) => [pattern, 1] as const), ...(more.said ?? [])],
  });
type ScopeTrace = {
  readonly scope?: {
    readonly asked: boolean;
    readonly skipped?: string;
    readonly fallback?: { readonly reason: string; readonly code?: string };
    readonly nodes: number;
    readonly questions: number;
    readonly yes: readonly string[];
    readonly yesCount: number;
    readonly closure?: number;
    readonly widened?: { readonly reason: string; readonly node?: string };
    readonly page?: {
      readonly via: string;
      readonly widened?: { readonly reason: string; readonly node?: string };
    };
  };
};
const scopeOf = (outcome: ClassifierTurnOutcome) => (outcome.trace as ScopeTrace).scope;
/** The criteria question `id` offered, in order. */
const criteriaOf = (
  h: {
    readonly requests: readonly Record<string, { readonly criteria?: Record<string, string> }>[];
  },
  id: string,
) => Object.values(h.requests.find((questions) => id in questions)![id]!.criteria!);

test("the scope questions go with edit-several, one per page, shell and collection, named from their nodes", async () => {
  const h = await scopeHarness([/about the collection tasks/u]);
  const outcome = await h.run();
  expect(h.sent()[1]).toEqual(["edit-several", ...SCOPE_IDS]);
  // The request's words order them, and nothing else: the ones about notes first.
  const named = await scopeHarness([], { message: 'rename the notes caption to "Go"' });
  await named.run();
  expect(named.sent()[1]).toEqual([
    "edit-several",
    "scope:route:/notes",
    "scope:collection:notes",
    ...SCOPE_IDS.filter((id) => !id.endsWith("notes")),
  ]);
  // Each question is named from its node: the page's screen and menu label, the collection's fields, the shell.
  expect(h.requests[1]!["scope:route:/tasks"]!.instructions).toContain(
    'TaskPage in src/tasks.tsx, listed in the menu as "To do"',
  );
  expect(h.requests[1]!["scope:collection:tasks"]!.instructions).toContain("title, done");
  expect(h.requests[1]!["scope:decl:layout#Layout"]!.instructions).toContain(
    "Layout in src/layout.tsx",
  );
  expect(scopeOf(outcome)).toMatchObject({
    asked: true,
    nodes: 8,
    questions: 8,
    yes: ["collection:tasks"],
    yesCount: 1,
  });
  expect(h.applicationGraph).toHaveBeenCalledTimes(1);
});

test("the scoped tier offers what the nodes answered yes reach on the derived graph, and nothing unrelated", async () => {
  const cases: readonly (readonly [
    about: RegExp,
    offered: readonly RegExp[],
    left: readonly RegExp[],
  ])[] = [
    // A screen that calls a native query, and the caller of a plain server function that finds tasks,
    // read the collection; the generated page's computed collection may be any one, so its instance is offered too.
    [
      /about the collection tasks/u,
      [
        /^JSX element <button> in src\/tasks\.tsx inside component TaskPage/u,
        /^JSX element <p> in src\/stats\.tsx/u,
        /^Owned \(library:Banner\) in src\/board\.tsx/u,
      ],
      [/<h1>/u, /<caption>/u, /<div> in src\/layout\.tsx/u],
    ],
    // A table reads its collection through a hook over a query (reverse `uses`): the walk stops at the table, not at the page that renders it.
    [
      /about the collection notes/u,
      [/^JSX element <caption> in src\/notes\.tsx inside component NoteTable/u],
      [/<h2>/u, /<button>/u],
    ],
    // A page reaches its screen, the JSX of the lowercase helper the screen calls, and its layout's shell; not another page or collection's readers.
    [
      /page at \/tasks,/u,
      [
        /^JSX element <span> in src\/tasks\.tsx:/u,
        /^JSX element <button> in src\/tasks\.tsx/u,
        /^JSX element <div> in src\/layout\.tsx/u,
      ],
      [/<caption>/u, /<p> /u, /^Owned/u, /<h1>/u],
    ],
    // A generated page is reached through its root: its instance is offered.
    [
      /page at \/board,/u,
      [/^Owned \(library:Banner\) in src\/board\.tsx/u],
      [/<button>/u, /<caption>/u],
    ],
  ];
  for (const [about, offered, left] of cases) {
    const h = await scopeHarness([about]);
    await h.run();
    const criteria = criteriaOf(h, "edit-target-scoped");
    for (const pattern of offered)
      expect(
        criteria.some((text) => pattern.test(text)),
        `${String(about)} offers ${String(pattern)}`,
      ).toBe(true);
    for (const pattern of left)
      expect(
        criteria.some((text) => pattern.test(text)),
        `${String(about)} leaves out ${String(pattern)}`,
      ).toBe(false);
    // The scoped tier is the round's target question; the project-wide one follows only its "none".
    expect(h.sent()[2]![0]).toBe("edit-target-scoped");
  }
});

/**
 * A filled CreateRecordAction page over `deals`: its link
 * picker loads options with `relationshipOptions` for a computed entry name, as the template does,
 * beside a `find` of its own collection; `tasks` is unrelated to it.
 */
const RELATIONSHIP_FILES = [
  {
    path: "src/schema.ts",
    source: `import { collection } from "karst/db";
export const Contacts = collection("contacts", { name: { type: "text", required: true } }, { title: "name" });
export const Deals = collection("deals", { title: { type: "text", required: true }, contact: { type: "relationship", collection: "contacts" } });
export const Tasks = collection("tasks", { label: { type: "text" } });
`,
  },
  {
    path: "src/router.ts",
    source: `import { createRouter, defineRoutes } from "@solidjs/router";
import { Home } from "./home";
import { DealPage } from "./deals";
import { TaskPage } from "./tasks";
export const routes = defineRoutes([{ path: "/", component: Home }, { path: "/deals", component: DealPage }, { path: "/tasks", component: TaskPage }]);
export const Router = createRouter({ routes });
`,
  },
  {
    path: "src/app.tsx",
    source: `import { Router } from "./router";
export function App() { return <Router />; }
`,
  },
  {
    path: "src/home.tsx",
    source: `export function Home() { return <main><h1>Welcome</h1></main>; }
`,
  },
  {
    path: "src/tasks.tsx",
    source: `import { find } from "karst/db";
import { query, createAsync } from "@solidjs/router";
export const loadTasks = query(async () => { "use server"; return find({ collection: "tasks" }); }, "tasks");
export function TaskPage() { const tasks = createAsync(() => loadTasks()); void tasks; return <section><button>Add task</button></section>; }
`,
  },
  {
    path: "src/deals.tsx",
    source: `import { CreateRecordForm } from "karst/catalog";
import { create, find, relationshipOptions } from "karst/db";
import { query, createAsync } from "@solidjs/router";
export const loadDeals = query(async () => { "use server"; return find({ collection: "deals" }); }, "deals");
export function DealPage() {
  const deals = createAsync(() => loadDeals());
  void deals;
  return <article><h2>Deals</h2><CreateRecordForm label="Create" fields={[{ name: "title", label: "Title", input: "text", required: true },
    { name: "contactId", label: "Contact", input: "relationship", required: false, collection: "contacts" }]}
    loadOptions={(field: string) => (async (name: string) => { "use server"; return relationshipOptions({ collection: "deals", field: name as never }); })(field)}
    run={(values) => (async (data: Readonly<Record<string, unknown>>) => { "use server"; await create({ collection: "deals", data: data as never }); })(values)} /></article>;
}
`,
  },
];

test("a filled create form's relationship picker reads its link targets: collection scope over an unrelated collection leaves the form page out", async () => {
  const harnessFor = (about: RegExp) =>
    elementEditHarness({
      files: RELATIONSHIP_FILES,
      graph: "derive",
      message: 'rename it to "Go"',
      said: [[about, 1]],
    });
  const tasks = await harnessFor(/about the collection tasks/u);
  await tasks.run();
  // The page reads only the picker's target (application-projection.test.ts proves the edges).
  const deals = [
    /^JSX element <h2> in src\/deals\.tsx/u,
    /^JSX element <article> in src\/deals\.tsx/u,
  ];
  const tasksCriteria = criteriaOf(tasks, "edit-target-scoped");
  expect(
    tasksCriteria.some((text) => text.startsWith("JSX element <button> in src/tasks.tsx")),
  ).toBe(true);
  for (const pattern of deals)
    expect(
      tasksCriteria.some((text) => pattern.test(text)),
      `tasks leaves out ${String(pattern)}`,
    ).toBe(false);
  const contacts = await harnessFor(/about the collection contacts/u);
  await contacts.run();
  const contactsCriteria = criteriaOf(contacts, "edit-target-scoped");
  for (const pattern of deals)
    expect(
      contactsCriteria.some((text) => pattern.test(text)),
      `contacts offers ${String(pattern)}`,
    ).toBe(true);
  expect(contactsCriteria.some((text) => /src\/tasks\.tsx/u.test(text))).toBe(false);
});

test("a dynamic component in the closure widens to the project-wide question; a generated page's computed href does not", async () => {
  const dynamic = await scopeHarness([/page at \/panel,/u], {
    picks: { "edit-target": /^JSX element <b> /u },
  });
  const widened = await dynamic.run();
  expect(widened.next, widened.summary).toEqual({ kind: "done" });
  expect(dynamic.sent()[2]![0]).toBe("edit-target");
  expect(dynamic.sent().flat()).not.toContain("edit-target-scoped");
  expect(scopeOf(widened)).toMatchObject({
    asked: true,
    yes: ["route:/panel"],
    widened: { reason: "dynamic-component", node: "decl:panel#PanelPage" },
  });
  expect(scopeOf(widened)).not.toHaveProperty("closure");
  // The answers decided the widening, so they were read.
  const questions = (
    widened.trace as { questions: readonly { readonly id: string; readonly used: boolean }[] }
  ).questions;
  expect(
    questions
      .filter((question) => question.id.startsWith("scope:"))
      .map((question) => question.used),
  ).toEqual(SCOPE_IDS.map(() => true));
  const generated = await scopeHarness([/page at \/board,/u], {
    picks: { "edit-target-scoped": /^Owned / },
  });
  const narrowed = await generated.run();
  expect(generated.sent()[2]![0]).toBe("edit-target-scoped");
  expect(scopeOf(narrowed)).toMatchObject({ asked: true, yes: ["route:/board"], closure: 4 });
  expect(scopeOf(narrowed)).not.toHaveProperty("widened");
});

test("the scoped tier's none asks the project-wide question, and something not listed alone on its tied form does too", async () => {
  const none = await scopeHarness([/page at \/tasks,/u], {
    picks: { "edit-target-scoped": "none", "edit-target": /^JSX element <h1> /u },
  });
  const outcome = await none.run();
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    'Changed "Welcome" <h1> in Home (src/home.tsx): text: "Go"',
  ]);
  expect(none.sent()[3]).toEqual(["edit-target"]);
  expect(scopeOf(outcome)!.widened).toEqual({ reason: "none" });

  const tied = await scopeHarness([/page at \/tasks,/u], {
    picks: {
      "edit-target-scoped": { tie: [/^JSX element <button> /u, /^JSX element <span> /u] },
      "edit-target": /^JSX element <h1> /u,
    },
  });
  const asked = await tied.run();
  expect(switchesOf(asked).labels).toEqual([
    "<span> (src/tasks.tsx)",
    '"Add task" <button> in TaskPage (src/tasks.tsx)',
    "Something not listed",
  ]);
  expect(asked.pending!.state).toMatchObject({
    kind: "edit-targets",
    decisions: { "edit-target-scoped": expect.any(Array) },
  });
  const before = tied.sent().length;
  const widened = await tied.answer(asked, { value: { targets: ["not-listed"] } });
  expect([widened.next, widened.summary]).toEqual([
    { kind: "done" },
    'Changed "Welcome" <h1> in Home (src/home.tsx): text: "Go"',
  ]);
  // The replay recalls the scope answers and the scoped tier; the project-wide question leaves out what the form offered.
  expect(tied.sent()[before]).toEqual(["edit-target"]);
  const projectWide = Object.values(tied.requests[before]!["edit-target"]!.criteria!);
  expect(
    projectWide.some(
      (text) => text.startsWith("JSX element <button> ") || text.startsWith("JSX element <span> "),
    ),
  ).toBe(false);
  expect(scopeOf(widened)!.widened).toEqual({ reason: "none" });
});

/** The candidate questions of the scoped round over `tasks`: its instance and the elements its closure reaches, in the candidates' order. */
const TASKS_CANDIDATES = [
  "edit-candidate-i:owned",
  "edit-candidate-e14",
  "edit-candidate-e15",
  "edit-candidate-e16",
  "edit-candidate-e17",
  "edit-count",
];
const ADD_TASK = /The thing: the element "Add task" <button> /u;
const TASK_SECTION = /The thing: the element [^\n]*<section> in TaskPage /u;
const WELCOME = /The thing: the element "Welcome" <h1> /u;

test("several things are first asked among the scope's candidates; no yes, a count above the yes answers, or something not listed asks every other candidate", async () => {
  const several = (said: readonly (readonly [RegExp, number])[], count: ScriptedPick) =>
    scopeHarness([/about the collection tasks/u], {
      nouls: { "edit-several": 1 },
      said,
      picks: { "edit-count": count },
    });
  // Answers that agree among the scoped candidates choose the target: the others are never asked.
  const narrowed = await several([[ADD_TASK, 1]], "one");
  const one = await narrowed.run();
  expect([one.next, one.summary]).toEqual([
    { kind: "done" },
    'Changed "Add task" <button> in TaskPage (src/tasks.tsx): text: "Go"',
  ]);
  expect(narrowed.sent()[2]).toEqual(TASKS_CANDIDATES);
  expect(
    narrowed
      .sent()
      .flat()
      .filter((id) => id.startsWith("edit-candidate-")),
  ).toEqual(TASKS_CANDIDATES.slice(0, -1));
  expect(scopeOf(one)).not.toHaveProperty("widened");

  // No yes and no unsure: every other candidate is asked, and the count is kept.
  const none = await several([], "one");
  const nothing = await none.run();
  expect(nothing.next).toMatchObject(
    leaves("no-target", "the request names no collection, no template instance and no element"),
  );
  const rest = none.sent()[3]!;
  expect(rest).toContain(
    none
      .sent()
      .flat()
      .find((id) => /^edit-candidate-e\d+$/u.test(id) && !TASKS_CANDIDATES.includes(id)),
  );
  expect(rest.filter((id) => TASKS_CANDIDATES.includes(id))).toEqual([]);
  expect(scopeOf(nothing)!.widened).toEqual({ reason: "no-candidate-yes" });

  // A count above the yes answers: the heading outside the scope is the second thing.
  const above = await several(
    [
      [ADD_TASK, 1],
      [WELCOME, 1],
    ],
    "two",
  );
  const both = await above.run();
  expect(both.next, both.summary).toEqual({ kind: "done" });
  expect(above.sets()).toEqual([
    [says(above.handle("<h1>"), "Go"), says(above.handle("<button>"), "Go")],
  ]);
  expect(scopeOf(both)!.widened).toEqual({ reason: "count-above-yes" });

  // The scoped form's "something not listed" replays over every candidate; that form's own leaves the classifier.
  const listed = await several(
    [
      [ADD_TASK, 1],
      [TASK_SECTION, 1],
    ],
    "two",
  );
  const form = await listed.run();
  expect(form.pending!.state).toMatchObject({ kind: "edit-targets", editScoped: true });
  expect(focusRequests(listed)).toHaveLength(1);
  const asked = listed.sent().length;
  const again = await listed.answer(form, { value: { targets: ["not-listed"] } });
  // Its recorded focused answers belong to the scoped form: the widened turn asks the form, not them.
  expect(focusRequests({ sent: () => listed.sent().slice(asked) })).toEqual([]);
  expect(listed.sent()[asked]!.filter((id) => TASKS_CANDIDATES.includes(id))).toEqual([]);
  expect(switchesOf(again).keys).toEqual(switchesOf(form).keys);
  expect(again.pending!.state).toMatchObject({ kind: "edit-targets", editWidened: true });
  expect(again.pending!.state).not.toHaveProperty("editScoped");
  expect(scopeOf(again)!.widened).toEqual({ reason: "not-listed" });
  expect((await listed.answer(again, { value: { targets: ["not-listed"] } })).next).toMatchObject(
    leaves(
      "no-target",
      "the request changes something that is not among the collections, template instances and elements the classifier can change",
    ),
  );
  expect(listed.mutate).not.toHaveBeenCalled();
  // The things switched on beside it start the widened form switched on.
  const section = switchesOf(form).labels.find((label) => /<section> in TaskPage/u.test(label))!;
  const kept = await listed.answer(form, {
    value: { targets: [switchesOf(form).key(section), "not-listed"] },
  });
  expect(switchesOf(kept).on).toContain(section);
  expect(kept.pending!.state).toMatchObject({ kind: "edit-targets", editWidened: true });
});

test("the scoped form's something not listed asks the widened form: the scoped form's focused answers are never read again", async () => {
  // The button and its section, answered higher, yes among the scoped candidates; the heading
  // outside the scope only in the widened round. Each round's answers ask the form.
  const said = [
    [ADD_TASK, 0.9],
    [TASK_SECTION, 1],
    [WELCOME, 1],
  ] as const;
  const make = (picks: Readonly<Record<string, ScriptedPick>> = {}) =>
    scopeHarness([/about the collection tasks/u], {
      nouls: { "edit-several": 1 },
      said,
      picks: { "edit-count": "two", ...picks },
    });
  // The candidate keys, the heading's from the widened round.
  const probe = await make();
  await probe.answer(await probe.run(), { value: { targets: ["not-listed"] } });
  const key = (thing: RegExp) =>
    probe.requests
      .flatMap((questions) => Object.entries(questions))
      .find(
        ([id, question]) => id.startsWith("edit-candidate-") && thing.test(question.instructions),
      )![0]
      .slice("edit-candidate-".length);
  const [button, section, welcome] = [key(ADD_TASK), key(TASK_SECTION), key(WELCOME)];
  // The scoped round's section picked at 0.55 is under the holder bar: the scoped form is asked. Read
  // again as recorded (at 1) beside the heading, it would settle on the section and the heading.
  const h = await make({
    [`edit-focus-${button}`]: {
      weights: [
        [section, 0.55],
        [button, 0.3],
        ["none", 0.15],
      ],
    },
    [`edit-focus-${welcome}`]: welcome,
  });
  const form = await h.run();
  expect(form.pending!.state).toMatchObject({ kind: "edit-targets", editScoped: true });
  expect(focusRequests(h)).toEqual([[`edit-focus-${button}`]]);
  const before = h.sent().length;
  const again = await h.answer(form, { value: { targets: ["not-listed"] } });
  expect(focusRequests({ sent: () => h.sent().slice(before) })).toEqual([]);
  expect(again.pending!.state).toMatchObject({ kind: "edit-targets", editWidened: true });
  expect(switchesOf(again).keys).toEqual(expect.arrayContaining([button, section, welcome]));
  expect(h.mutate).not.toHaveBeenCalled();
});

test("a Helm pick asks no scope question, and a page answer that settles the target leaves the scope answers unused", async () => {
  const page = await pageOf(SCOPE_FILES, {
    route: "/tasks",
    picks: [{ at: ["<button>"], text: "Add task" }],
    mounted: [["src/tasks.tsx", "TaskPage"]],
  });
  const picked = await scopeHarness([/about the collection tasks/u], {
    picks: { "edit-page": "loaded", "edit-target-selected": /^JSX element <button> /u },
  });
  const outcome = await picked.run({ page });
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    'Changed "Add task" <button> in TaskPage (src/tasks.tsx): text: "Go"',
  ]);
  expect(picked.sent()[1]).toEqual(["edit-several"]);
  expect(scopeOf(outcome)).toEqual({
    asked: false,
    skipped: "helm-picks",
    nodes: 0,
    questions: 0,
    yes: [],
    yesCount: 0,
  });
  // The graph is read once for the turn's overview, not for a scope round.
  expect(picked.applicationGraph).toHaveBeenCalledTimes(1);

  const named = await scopeHarness([/about the collection tasks/u], {
    picks: { "edit-page": /^The page .*\/notes/u, "edit-target-page": /^JSX element <h2> /u },
  });
  const settled = await named.run();
  expect([settled.next, settled.summary]).toEqual([
    { kind: "done" },
    'Changed "All notes" <h2> in NotePage (src/notes.tsx): text: "Go"',
  ]);
  expect(named.sent()[3]).toEqual(["edit-target-page"]);
  const questions = (
    settled.trace as { questions: readonly { readonly id: string; readonly used: boolean }[] }
  ).questions;
  expect(
    questions
      .filter(
        (question) => question.id.startsWith("scope:") || question.id === "edit-target-scoped",
      )
      .map((question) => question.used),
  ).toEqual([...SCOPE_IDS.map(() => false), false]);
});

test("a resumed scoped tie keeps its offers: a pick is the target, and its declining replay recalls the scope answers; a lost scope or a moved head does not resume", async () => {
  const h = await scopeHarness([/page at \/tasks,/u], {
    picks: {
      "edit-target-scoped": { tie: [/^JSX element <button> /u, /^JSX element <span> /u] },
      "edit-target": /^JSX element <h1> /u,
    },
  });
  const asked = await h.run();
  const stored = {
    ...asked,
    pending: JSON.parse(JSON.stringify(asked.pending)) as NonNullable<
      ClassifierTurnOutcome["pending"]
    >,
  };
  const button = switchesOf(asked).key('"Add task" <button> in TaskPage (src/tasks.tsx)');
  const before = h.sent().length;
  const outcome = await h.answer(asked, { value: { targets: [button] } });
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    'Changed "Add task" <button> in TaskPage (src/tasks.tsx): text: "Go"',
  ]);
  expect(h.sent().slice(before)).toEqual([roundOf(button), ["review1-leftover", "review1-next"]]);
  expect(scopeOf(outcome)).toBeUndefined();
  // Each turn reads the graph once.
  expect(h.applicationGraph).toHaveBeenCalledTimes(2);
  // As after a restart: the scope answers and the scoped tier's tie are recalled, so its "none" goes on to the project-wide question alone.
  const resumed = h.sent().length;
  const declined = await h.answer(stored, { value: { targets: ["not-listed"] } });
  expect(declined.summary).toBe('Changed "Welcome" <h1> in Home (src/home.tsx): text: "Go"');
  expect(h.sent()[resumed]).toEqual(["edit-target"]);
  expect(scopeOf(declined)).toMatchObject({
    asked: true,
    yes: ["route:/tasks"],
    closure: 5,
    widened: { reason: "none" },
  });
  // A replay that cannot read the scope again does not ask the project-wide question in the scoped tier's place.
  h.applicationGraph.mockRejectedValueOnce(new Error("the graph read failed"));
  expect((await h.answer(stored, { value: { targets: ["not-listed"] } })).next).toMatchObject(
    stale("unreadable"),
  );
  (h.observed as { basis: unknown }).basis = {
    ...basis,
    snapshot: { ...basis.snapshot, revision: 4 },
  };
  expect((await h.answer(stored, { value: { targets: [button] } })).next).toMatchObject(
    stale("head"),
  );
});

test("a refused, faulted or other-basis graph read runs the turn without scope and says why", async () => {
  const without = await scopeHarness([/about the collection tasks/u], {
    graph: "fault",
    picks: { "edit-target": /^JSX element <h1> /u },
  });
  const plain = await without.run();
  expect(plain.next, plain.summary).toEqual({ kind: "done" });
  expect(without.sent()[1]).toEqual(["edit-several"]);
  expect(scopeOf(plain)).toEqual({
    asked: false,
    fallback: { reason: "fault" },
    nodes: 0,
    questions: 0,
    yes: [],
    yesCount: 0,
  });
  for (const [graph, fallback] of [
    ["refused", { reason: "refused", code: "KST_WORKING_DRAFT_PENDING" }],
    ["basis", { reason: "basis" }],
  ] as const) {
    const h = await scopeHarness([/about the collection tasks/u], {
      graph,
      picks: { "edit-target": /^JSX element <h1> /u },
    });
    const outcome = await h.run();
    expect([outcome.next, outcome.summary, h.sent()], graph).toEqual([
      plain.next,
      plain.summary,
      without.sent(),
    ]);
    expect(scopeOf(outcome), graph).toEqual({
      asked: false,
      fallback,
      nodes: 0,
      questions: 0,
      yes: [],
      yesCount: 0,
    });
    expect(h.applicationGraph).toHaveBeenCalledTimes(1);
  }
});

test("more scope nodes than one request holds beside edit-several skip the round; a program target is asked none", async () => {
  const collections = (count: number): ElementFiles => [
    {
      path: "src/schema.ts",
      source: `import { collection } from "karst/db";\n${Array.from(
        { length: count },
        (_, index) =>
          `export const C${index} = collection("c${index}", { name: { type: "text" } });\n`,
      ).join("")}`,
    },
    {
      path: "src/app.tsx",
      source: "export function App() { return <main><h1>Projects</h1></main>; }\n",
    },
  ];
  const over = await elementEditHarness({
    files: collections(32),
    graph: "derive",
    picks: { "edit-target": /^JSX element <h1> /u },
  });
  const skipped = await over.run();
  expect(skipped.next, skipped.summary).toEqual({ kind: "done" });
  expect(over.sent()[1]).toEqual(["edit-several"]);
  expect(scopeOf(skipped)).toEqual({
    asked: false,
    skipped: "over-cap",
    nodes: 32,
    questions: 0,
    yes: [],
    yesCount: 0,
  });
  const fits = await elementEditHarness({
    files: collections(31),
    graph: "derive",
    picks: { "edit-target": /^JSX element <h1> /u },
  });
  const asked = await fits.run();
  expect(scopeOf(asked)).toMatchObject({ asked: true, nodes: 31, questions: 31 });
  expect(
    fits
      .sent()
      .flat()
      .filter((id) => id.startsWith("scope:")),
  ).toHaveLength(31);

  const program = await elementEditHarness({
    files: PROGRAM_FILES,
    program: true,
    graph: "fault",
    message: "remove the heading",
    changes: ["remove"],
    picks: { "edit-target": /JSX element <h1> /u },
  });
  const outcome = await program.run();
  expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
  expect(program.sent()[1]).toEqual(["edit-several"]);
  expect(scopeOf(outcome)).toEqual({
    asked: false,
    skipped: "program",
    nodes: 0,
    questions: 0,
    yes: [],
    yesCount: 0,
  });
  expect(program.applicationGraph).not.toHaveBeenCalled();
});

test("edit-several and the scope questions that the client would split into two requests skip the round", async () => {
  // Thirty-one collections fit beside edit-several by count; the request's size decides. The turn ends at the edit-several tie.
  const fields = Object.fromEntries(
    Array.from({ length: 6 }, (_, index) => [`detail_${index}`, { type: "text" }]),
  );
  const files: ElementFiles = [
    {
      path: "src/schema.ts",
      source: `import { collection } from "karst/db";\n${Array.from(
        { length: 31 },
        (_, index) =>
          `export const C${index} = collection("c${index}", ${JSON.stringify(fields)});\n`,
      ).join("")}`,
    },
    {
      path: "src/app.tsx",
      source: "export function App() { return <main><h1>Projects</h1></main>; }\n",
    },
  ];
  const several = (limits?: Partial<ClassifierConfiguration>) =>
    elementEditHarness({
      files,
      graph: "derive",
      nouls: { "edit-several": 0.5 },
      ...(limits === undefined ? {} : { limits }),
    });
  const fits = await several();
  expect((await fits.run()).pending!.state).toMatchObject({
    kind: "tie",
    question: "edit-several",
  });
  expect(fits.sent()[1]).toHaveLength(32);
  // The smallest request size that holds the request without the overview, by the client's own packing; one token less
  // splits it even without the overview, which rides only where it costs no request.
  const asked = Object.entries(fits.requests[1]!) as [
    string,
    { readonly type: "noul"; readonly instructions: string },
  ][];
  const { application: _application, ...bare } = fits.states[1]!;
  const chunks = (maxRequestTokens: number) => {
    const packed = packClassifierRequests(
      { ...CLASSIFIER_CONFIGURATION, maxRequestTokens },
      bare,
      asked,
    );
    return "chunks" in packed ? packed.chunks.length : Infinity;
  };
  // The smallest size that packs the request whole: a binary search over the client's packing.
  let tokens = CLASSIFIER_CONFIGURATION.maxRequestTokens;
  for (let low = 1; low < tokens;) {
    const middle = Math.floor((low + tokens) / 2);
    if (chunks(middle) === 1) tokens = middle;
    else low = middle + 1;
  }
  expect(chunks(tokens)).toBe(1);
  expect(chunks(tokens - 1)).toBe(2);
  const split = await several({ maxRequestTokens: tokens - 1 });
  const skipped = await split.run();
  expect(skipped.pending!.state).toMatchObject({ kind: "tie", question: "edit-several" });
  expect(split.sent()[1]).toEqual(["edit-several"]);
  expect(scopeOf(skipped)).toEqual({
    asked: false,
    skipped: "over-cap",
    nodes: 31,
    questions: 0,
    yes: [],
    yesCount: 0,
  });
});

test("a scope round with no scope node, or two that read the same, is skipped and says why", async () => {
  const plain = await elementEditHarness({
    files: [
      {
        path: "src/app.tsx",
        source: "export function App() { return <main><h1>Projects</h1></main>; }\n",
      },
    ],
    graph: "derive",
    picks: { "edit-target": /^JSX element <h1> /u },
  });
  const none = await plain.run();
  expect(none.next, none.summary).toEqual({ kind: "done" });
  expect(scopeOf(none)).toEqual({
    asked: false,
    skipped: "no-nodes",
    nodes: 0,
    questions: 0,
    yes: [],
    yesCount: 0,
  });
  // A collection's name may hold any text: "notes, which has the fields body" with no field reads as notes with its body.
  const alike = await elementEditHarness({
    files: [
      {
        path: "src/schema.ts",
        source: `import { collection } from "karst/db";
export const Notes = collection("notes", { body: { type: "text" } });
export const Odd = collection("notes, which has the fields body", {});
`,
      },
      {
        path: "src/app.tsx",
        source: "export function App() { return <main><h1>Projects</h1></main>; }\n",
      },
    ],
    graph: "derive",
    picks: { "edit-target": /^JSX element <h1> /u },
  });
  const same = await alike.run();
  expect(same.next, same.summary).toEqual({ kind: "done" });
  expect(alike.sent()[1]).toEqual(["edit-several"]);
  expect(scopeOf(same)).toEqual({
    asked: false,
    skipped: "alike",
    nodes: 2,
    questions: 0,
    yes: [],
    yesCount: 0,
  });
});

test("a collection's scope question lists its fields within the bound of a collection candidate's", async () => {
  const names = Array.from({ length: 40 }, (_, index) => `a_rather_long_field_name_${index}`);
  const h = await elementEditHarness({
    files: [
      {
        path: "src/schema.ts",
        source: `import { collection } from "karst/db";
export const Wide = collection("wide", ${JSON.stringify(Object.fromEntries(names.map((name) => [name, { type: "text" }])))});
`,
      },
      {
        path: "src/app.tsx",
        source: "export function App() { return <main><h1>Projects</h1></main>; }\n",
      },
    ],
    graph: "derive",
    picks: { "edit-target": /^JSX element <h1> /u },
  });
  await h.run();
  const listed = names.join(", ").slice(0, 240);
  expect(h.requests[1]!["scope:collection:wide"]!.instructions).toContain(`${listed}?`);
  expect(h.requests[1]!["scope:collection:wide"]!.instructions).not.toContain(
    names.join(", ").slice(0, 241),
  );
  // The overview keeps every field name.
  expect(applicationOf(h)!.collections).toEqual([{ name: "wide", fields: names }]);
});

/** Two pages under a shell that shows a heading: `/a` lists two paragraphs and an emphasis, `/b` two headings alike the shell's. */
const LOOKALIKE_FILES = [
  {
    path: "src/router.ts",
    source: `import { createRouter, defineRoutes } from "@solidjs/router";
import { A } from "./a";
import { B } from "./b";
import { Shell } from "./shell";
export const routes = defineRoutes([{ component: Shell, children: [{ path: "/a", component: A }, { path: "/b", component: B }] }]);
export const Router = createRouter({ routes });
`,
  },
  {
    path: "src/app.tsx",
    source: `import { Router } from "./router";
export function App() { return <Router />; }
`,
  },
  {
    path: "src/shell.tsx",
    source: `export function Shell(props: { children?: any }) { return <div><h2>Shell</h2>{props.children}</div>; }
`,
  },
  {
    path: "src/a.tsx",
    source: `export function A() { return <article><p>Alpha one</p><p>Alpha two</p><em>Only</em></article>; }
`,
  },
  {
    path: "src/b.tsx",
    source: `export function B() { return <section><h2>One</h2><h2>Two</h2></section>; }
`,
  },
];

test("something not listed on a page tier's look-alike form declines that tier, not the scoped tier the page answer set aside", async () => {
  // The scoped tier (about /a) ties or picks; the page answer names /b, whose tier settles on a heading that has look-alikes.
  for (const [name, scoped] of [
    [
      "a tied scoped tier",
      { tie: [/^JSX element <p> [^\n]*\n<p>Alpha one/u, /^JSX element <p> [^\n]*\n<p>Alpha two/u] },
    ],
    ["a scoped pick among the look-alikes", /^JSX element <h2> in src\/shell\.tsx/u],
  ] as const) {
    const h = await elementEditHarness({
      files: LOOKALIKE_FILES,
      graph: "derive",
      message: 'rename it to "Go"',
      said: [[/page at \/a,/u, 1]],
      picks: {
        "edit-page": /^The page \/b/u,
        "edit-target-scoped": scoped,
        "edit-target-page": /^JSX element <h2> [^\n]*\n<h2>One/u,
        "edit-target": /^JSX element <em> /u,
      },
    });
    const asked = await h.run();
    expect(asked.next, `${name}: ${asked.summary} ${JSON.stringify(h.sent())}`).toEqual({
      kind: "pending",
    });
    expect(switchesOf(asked).labels, name).toEqual(
      expect.arrayContaining([
        '"One" <h2> in B (src/b.tsx)',
        '"Two" <h2> in B (src/b.tsx)',
        '"Shell" <h2> in Shell (src/shell.tsx)',
      ]),
    );
    expect(asked.pending!.state, name).toMatchObject({
      kind: "edit-targets",
      editTier: "edit-target-page",
      editGraph: true,
    });
    const declined = await h.answer(asked, { value: { targets: ["not-listed"] } });
    // The page tier's none goes on to the project-wide question, which offers none of the declined headings.
    expect([declined.next, declined.summary], name).toEqual([
      { kind: "done" },
      'Changed "Only" <em> in A (src/a.tsx): text: "Go"',
    ]);
    expect(h.edits(), name).toEqual([
      [
        "nf-edit",
        {
          operations: [{ kind: "jsx.content.set", target: h.handle("<em>"), content: text("Go") }],
        },
        undefined,
      ],
    ]);
    expect(
      criteriaOf(h, "edit-target").some((criterion) => criterion.startsWith("JSX element <h2> ")),
      name,
    ).toBe(false);
  }
});

test("a replay follows its turn's graph mode: without the graph it asks no scope, and a scope it answered must be read again", async () => {
  // The first turn's read faults: the project-wide question settles on the heading, and the text change ties.
  const h = await scopeHarness([/page at \/tasks,/u], {
    nouls: { "edit-cap-label": 0.5 },
    picks: {
      "edit-target": /^JSX element <h1> /u,
      "edit-target-scoped": /^JSX element <button> /u,
    },
  });
  h.applicationGraph.mockRejectedValueOnce(new Error("the graph read failed"));
  const asked = await h.run();
  expect(asked.pending!.state).toMatchObject({
    kind: "tie",
    question: "edit-cap-label",
    editGraph: false,
  });
  // The reply's read succeeds; the replay still asks no scope question, so the answer changes the heading it was given for.
  const before = h.sent().length;
  const replayed = await h.answer(asked, { option: "yes" });
  expect([replayed.next, replayed.summary]).toEqual([
    { kind: "done" },
    'Changed "Welcome" <h1> in Home (src/home.tsx): text: "Go"',
  ]);
  expect(
    h
      .sent()
      .slice(before)
      .flat()
      .filter((id) => id.startsWith("scope:") || id === "edit-target-scoped"),
  ).toEqual([]);
  expect(scopeOf(replayed)).toEqual({
    asked: false,
    fallback: { reason: "replay" },
    nodes: 0,
    questions: 0,
    yes: [],
    yesCount: 0,
  });
  // The overview is state: the reply's state carries it.
  expect(h.states.at(-1)).toHaveProperty("application");

  // A turn that read the graph and settled in its scope: a reply whose read fails does not resume.
  const scoped = await scopeHarness([/page at \/tasks,/u], {
    nouls: { "edit-cap-label": 0.5 },
    picks: { "edit-target-scoped": /^JSX element <button> /u },
  });
  const tie = await scoped.run();
  expect(tie.pending!.state).toMatchObject({
    kind: "tie",
    question: "edit-cap-label",
    editGraph: true,
  });
  scoped.applicationGraph.mockRejectedValueOnce(new Error("the graph read failed"));
  expect((await scoped.answer(tie, { option: "yes" })).next).toMatchObject(stale("unreadable"));
  expect((await scoped.answer(tie, { option: "yes" })).summary).toBe(
    'Changed "Add task" <button> in TaskPage (src/tasks.tsx): text: "Go"',
  );
});

test("the scoped tier follows a page answer that settles no page: a page not listed, or a named page whose closure may hide an edge", async () => {
  const page = await pageOf(SCOPE_FILES, {
    route: "/",
    rows: [{ at: ["<h1>"], text: "Welcome" }],
    mounted: [["src/home.tsx", "Home"]],
  });
  for (const [name, answer] of [
    ["not listed", "none"],
    ["a dynamic page", /^The page \/panel/u],
  ] as const) {
    const h = await scopeHarness([/page at \/tasks,/u], {
      picks: {
        "edit-page": answer,
        "edit-target-on-page": /^JSX element <h1> /u,
        "edit-target-scoped": /^JSX element <button> /u,
      },
    });
    const outcome = await h.run({ page });
    expect([outcome.next, outcome.summary], name).toEqual([
      { kind: "done" },
      'Changed "Add task" <button> in TaskPage (src/tasks.tsx): text: "Go"',
    ]);
    // The on-page tier was the round's; the page answer drops it, and the scoped tier is asked on its own.
    expect(h.sent()[2]![0], name).toBe("edit-target-on-page");
    expect(h.sent()[3], name).toEqual(["edit-target-scoped"]);
    const questions = (
      outcome.trace as { questions: readonly { readonly id: string; readonly used: boolean }[] }
    ).questions;
    expect(
      questions
        .filter((question) => question.id.startsWith("scope:"))
        .every((question) => question.used),
      name,
    ).toBe(true);
    expect(scopeOf(outcome), name).not.toHaveProperty("widened");
  }
});

/**
 * Pages whose screens are a default export, and a page that renders a template instance's member,
 * whose edges are its root's (`i:owned`, root `Owned`, member `Part`). An export under another name
 * is not admitted (KST_IMPORT_EXPORT_FORM_UNSUPPORTED), so a module statement's local name is its declaration's.
 */
const NAMED_FILES = [
  {
    path: "src/router.ts",
    source: `import { createRouter, defineRoutes } from "@solidjs/router";
import Home from "./home";
import { XPage } from "./x";
export const routes = defineRoutes([{ path: "/", component: Home }, { path: "/x", component: XPage }]);
export const Router = createRouter({ routes });
`,
  },
  {
    path: "src/app.tsx",
    source: `import { Router } from "./router";
export function App() { return <Router />; }
`,
  },
  {
    path: "src/home.tsx",
    source: `export default function Home() { return <main><h1>Home page</h1></main>; }
`,
  },
  {
    path: "src/owned.tsx",
    source: `${SCOPE_MARKER}
export function Owned() { return <aside>Root</aside>; }
/** @template-instance-member i:owned c:part 0 */
export function Part() { return <em>Part</em>; }
`,
  },
  {
    path: "src/x.tsx",
    source: `import { Part } from "./owned";
export function XPage() { return <article><h3>X page</h3><Part /></article>; }
`,
  },
];

test("the closure maps a default export, and an instance's member through its root, to their candidates", async () => {
  const cases: readonly (readonly [
    about: RegExp,
    offered: readonly RegExp[],
    left: readonly RegExp[],
  ])[] = [
    [/page at \/,/u, [/^JSX element <h1> in src\/home\.tsx/u], [/<h3>/u, /^Owned /u]],
    [
      /page at \/x,/u,
      [/^JSX element <h3> in src\/x\.tsx/u, /^Owned \(library:Banner\) in src\/owned\.tsx/u],
      [/<h1>/u],
    ],
  ];
  for (const [about, offered, left] of cases) {
    const h = await elementEditHarness({
      files: NAMED_FILES,
      graph: "derive",
      owned: [
        ["<aside>", "Owned"],
        ["<em>", "Part"],
      ],
      message: 'rename it to "Go"',
      said: [[about, 1]],
    });
    const outcome = await h.run();
    // The closure narrowed: the scoped tier was asked over it.
    expect(scopeOf(outcome)!.closure, String(about)).toBeGreaterThan(1);
    const criteria = criteriaOf(h, "edit-target-scoped");
    for (const pattern of offered)
      expect(
        criteria.some((text) => pattern.test(text)),
        `${String(about)} offers ${String(pattern)}`,
      ).toBe(true);
    for (const pattern of left)
      expect(
        criteria.some((text) => pattern.test(text)),
        `${String(about)} leaves out ${String(pattern)}`,
      ).toBe(false);
  }
});

// ---------------------------------------------------------------------------------------------
// A named page's closure on the application graph.

/** Two pages behind a barrel under one layout, and a page with a computed `Dynamic` component. */
const BARREL_FILES = [
  {
    path: "src/router.ts",
    source: `import { createRouter, defineRoutes } from "@solidjs/router";
import { Alpha, Beta, Panel } from "./pages";
import { Shell } from "./shell";
export const routes = defineRoutes([{ component: Shell, children: [{ path: "/alpha", component: Alpha }, { path: "/beta", component: Beta }, { path: "/panel", component: Panel }] }]);
export const Router = createRouter({ routes });
`,
  },
  {
    path: "src/app.tsx",
    source: `import { Router } from "./router";
export function App() { return <Router />; }
`,
  },
  {
    path: "src/pages.ts",
    source: `export { Alpha } from "./pages/alpha";
export { Beta } from "./pages/beta";
export { Panel } from "./pages/panel";
`,
  },
  {
    path: "src/pages/alpha.tsx",
    source: `export function Alpha() { return <article><h2>Alpha page</h2></article>; }
`,
  },
  {
    path: "src/pages/beta.tsx",
    source: `export function Beta() { return <article><h2>Beta page</h2></article>; }
`,
  },
  {
    path: "src/pages/panel.tsx",
    source: `import { Dynamic } from "@solidjs/web";
export function Panel(props: { view?: any }) { return <div><Dynamic component={props.view} /><h2>Panel page</h2></div>; }
`,
  },
  {
    path: "src/shell.tsx",
    source: `export function Shell(props: { children?: any }) { return <div><header><h1>Shell title</h1></header>{props.children}</div>; }
`,
  },
];
const barrelHarness = (
  page: RegExp,
  heading: string,
  more: Parameters<typeof elementEditHarness>[0] = {},
) =>
  elementEditHarness({
    files: BARREL_FILES,
    message: `rename the ${heading} heading to "Go"`,
    ...more,
    picks: { "edit-page": page, ...more.picks },
  });
/** The elements the named page's question offers, as the headings they are. */
const pageOffers = (h: Parameters<typeof criteriaOf>[0]) =>
  criteriaOf(h, "edit-target-page")
    .map((criterion) => criterion.split(":\n")[0]!)
    .filter((label) => label.startsWith("JSX element"));

test("a named page reached through a barrel re-export asks the page's closure on the graph, and the project-wide question without it", async () => {
  const h = await barrelHarness(/^The page .*\/alpha/u, "Alpha page", {
    graph: "derive",
    picks: { "edit-target-page": /^JSX element <h2> / },
  });
  const outcome = await h.run();
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    'Changed "Alpha page" <h2> in Alpha (src/pages/alpha.tsx): text: "Go"',
  ]);
  expect(pageOffers(h)).toEqual(
    expect.arrayContaining(["JSX element <h2> in src/pages/alpha.tsx inside component Alpha"]),
  );
  // The page's layout chain is in the tier, and the sibling pages are not.
  expect(pageOffers(h)).toEqual(
    expect.arrayContaining(["JSX element <h1> in src/shell.tsx inside component Shell"]),
  );
  expect(
    pageOffers(h).filter((label) => label.includes("beta.tsx") || label.includes("panel.tsx")),
  ).toEqual([]);
  // Without the graph, the barrel's re-export is an unresolved edge today: the page widens.
  const plain = await barrelHarness(/^The page .*\/alpha/u, "Alpha page", {
    picks: { "edit-target": /^JSX element <h2> in src\/pages\/alpha/u },
  });
  expect((await plain.run()).next).toEqual({ kind: "done" });
  expect(plain.sent().flat()).not.toContain("edit-target-page");
});

test("a named page whose closure may hide an edge widens to the project-wide question", async () => {
  // The scope answer makes the scoped tier first, so the project-wide question follows the page answer.
  const h = await barrelHarness(/^The page .*\/panel/u, "Panel page", {
    graph: "derive",
    said: [[/page at \/alpha,/u, 1]],
    picks: { "edit-target": /^JSX element <h2> in src\/pages\/panel/u },
  });
  const outcome = await h.run();
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    'Changed "Panel page" <h2> in Panel (src/pages/panel.tsx): text: "Go"',
  ]);
  expect(h.sent()[2]![0]).toBe("edit-target-scoped");
  expect(h.sent().flat()).not.toContain("edit-target-page");
  expect(scopeOf(outcome)!.page).toEqual({
    via: "graph",
    widened: { reason: "dynamic-component", node: "decl:pages/panel#Panel" },
  });
});

test("an unreadable sibling route under the shell widens neither the named page nor a page scope node", async () => {
  // A computed path is no route row: the projection marks the shell's layout route-gap, which hides none of the page's own edges.
  const files: ElementFiles = BARREL_FILES.map((file) =>
    file.path !== "src/router.ts"
      ? file
      : {
          ...file,
          source: file.source
            .replace(
              'import { Shell } from "./shell";',
              'import { Shell } from "./shell";\nconst EXTRA = "/ex" + "tra";',
            )
            .replace(
              '{ path: "/panel", component: Panel }',
              '{ path: "/panel", component: Panel }, { path: EXTRA, component: Beta }',
            ),
        },
  );
  const h = await barrelHarness(/^The page .*\/alpha/u, "Alpha page", {
    files,
    graph: "derive",
    picks: { "edit-target-page": /^JSX element <h2> / },
  });
  const outcome = await h.run();
  const read = (await h.applicationGraph.mock.results[0]!.value) as {
    readonly graph: {
      readonly rows: readonly {
        readonly id: string;
        readonly kind: string;
        readonly incomplete?: readonly string[];
      }[];
    };
  };
  expect(
    read.graph.rows
      .filter((row) => row.incomplete?.includes("route-gap") === true)
      .map((row) => row.kind),
  ).toEqual(["route"]);
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    'Changed "Alpha page" <h2> in Alpha (src/pages/alpha.tsx): text: "Go"',
  ]);
  expect(h.sent().flat()).toContain("edit-target-page");
  expect(scopeOf(outcome)!.page).toEqual({ via: "graph" });
  // The page's scope node narrows the same way.
  const scoped = await barrelHarness(/^The page .*\/alpha/u, "Alpha page", {
    files,
    graph: "derive",
    said: [[/page at \/alpha,/u, 1]],
    picks: { "edit-page": "none", "edit-target-scoped": /^JSX element <h2> / },
  });
  const narrowed = await scoped.run();
  expect([narrowed.next, narrowed.summary]).toEqual([
    { kind: "done" },
    'Changed "Alpha page" <h2> in Alpha (src/pages/alpha.tsx): text: "Go"',
  ]);
  expect(scopeOf(narrowed)).toMatchObject({
    asked: true,
    yes: ["route:/alpha"],
    closure: expect.any(Number),
  });
  expect(scopeOf(narrowed)).not.toHaveProperty("widened");
});

test("a named page whose route has no node in the graph takes its source traversal, and says so", async () => {
  // A page row whose only child row is unreadable is a layout to the projection (`route:/b~layout`), and a page to the Router table.
  const files: ElementFiles = [
    {
      path: "src/router.ts",
      source: `import { createRouter, defineRoutes } from "@solidjs/router";
import { A } from "./a";
import { B } from "./b";
const EXTRA = "/ex" + "tra";
export const routes = defineRoutes([{ path: "/a", component: A }, { path: "/b", component: B, children: [{ path: EXTRA, component: A }] }]);
export const Router = createRouter({ routes });
`,
    },
    {
      path: "src/app.tsx",
      source: `import { Router } from "./router";
export function App() { return <Router />; }
`,
    },
    {
      path: "src/a.tsx",
      source: `export function A() { return <article><p>Alpha</p></article>; }
`,
    },
    {
      path: "src/b.tsx",
      source: `export function B() { return <section><h2>Beta</h2></section>; }
`,
    },
  ];
  const h = await elementEditHarness({
    files,
    graph: "derive",
    message: 'rename the Beta heading to "Go"',
    picks: { "edit-page": /^The page \/b/u, "edit-target-page": /^JSX element <h2> / },
  });
  const outcome = await h.run();
  expect([outcome.next, outcome.summary]).toEqual([
    { kind: "done" },
    'Changed "Beta" <h2> in B (src/b.tsx): text: "Go"',
  ]);
  expect(pageOffers(h)).toEqual(
    expect.arrayContaining(["JSX element <h2> in src/b.tsx inside component B"]),
  );
  expect(scopeOf(outcome)!.page).toEqual({ via: "no-route-node" });
  // Its turn read the graph: a reply replays on the graph too.
  expect(h.applicationGraph).toHaveBeenCalledTimes(1);
});

test("a named page's replay follows its turn's graph mode: the source traversal without it, a refusal when its closure cannot be read again", async () => {
  // The first turn's read faults: the barrel widens the page to the project-wide question, and the text change ties.
  const plain = await barrelHarness(/^The page .*\/alpha/u, "Alpha page", {
    graph: "derive",
    nouls: { "edit-cap-label": 0.5 },
    picks: {
      "edit-target": /^JSX element <h2> in src\/pages\/alpha/u,
      "edit-target-page": /^JSX element <h1> /u,
    },
  });
  plain.applicationGraph.mockRejectedValueOnce(new Error("the graph read failed"));
  const asked = await plain.run();
  expect(asked.pending!.state).toMatchObject({
    kind: "tie",
    question: "edit-cap-label",
    editGraph: false,
  });
  const replayed = await plain.answer(asked, { option: "yes" });
  expect([replayed.next, replayed.summary]).toEqual([
    { kind: "done" },
    'Changed "Alpha page" <h2> in Alpha (src/pages/alpha.tsx): text: "Go"',
  ]);
  expect(plain.sent().flat()).not.toContain("edit-target-page");
  expect(scopeOf(replayed)?.fallback).toEqual({ reason: "replay" });
  // A turn whose page tier read the graph: a reply whose read fails does not resume.
  const graphed = await barrelHarness(/^The page .*\/alpha/u, "Alpha page", {
    graph: "derive",
    nouls: { "edit-cap-label": 0.5 },
    picks: { "edit-target-page": /^JSX element <h2> / },
  });
  const tie = await graphed.run();
  expect(tie.pending!.state).toMatchObject({
    kind: "tie",
    question: "edit-cap-label",
    editGraph: true,
  });
  graphed.applicationGraph.mockRejectedValueOnce(new Error("the graph read failed"));
  expect((await graphed.answer(tie, { option: "yes" })).next).toMatchObject(stale("unreadable"));
});

test("a named page falls back to its source traversal when the graph read fails, and says why", async () => {
  for (const graph of ["refused", "fault", "basis"] as const) {
    const h = await barrelHarness(/^The page .*\/alpha/u, "Alpha page", {
      graph,
      picks: { "edit-target": /^JSX element <h2> in src\/pages\/alpha/u },
    });
    const outcome = await h.run();
    expect(outcome.next, graph).toEqual({ kind: "done" });
    expect(h.sent().flat(), graph).not.toContain("edit-target-page");
    expect(scopeOf(outcome)?.fallback?.reason, graph).toBe(graph);
  }
});

// ---------------------------------------------------------------------------------------------
// Round 1's overview of the application: the state
// carries the graph's collections, pages, screens and shells, and counts of the rest.

/** The `application` of request `at`'s state. */
const applicationOf = (h: { readonly states: readonly Record<string, unknown>[] }, at = 0) =>
  h.states[at]!.application as
    | {
        readonly collections: readonly { readonly name: string }[];
        readonly pages: readonly unknown[];
        readonly screens: readonly string[];
        readonly shells: readonly string[];
        readonly counts: unknown;
        readonly omitted?: number;
      }
    | undefined;
const COLLECTIONS_ONLY = (count: number): ElementFiles => [
  {
    path: "src/schema.ts",
    source: `import { collection } from "karst/db";\n${Array.from(
      { length: count },
      (_, index) =>
        `export const C${index} = collection("c${index}", { name: { type: "text" } });\n`,
    ).join("")}`,
  },
  {
    path: "src/app.tsx",
    source: "export function App() { return <main><h1>Projects</h1></main>; }\n",
  },
];

test("round 1's state describes the application: collections with fields, pages with screen and menu label, shells, and counts", async () => {
  const h = await scopeHarness([/about the collection tasks/u]);
  await h.run();
  expect(h.states[0]!.application).toEqual({
    collections: [
      { name: "notes", fields: ["body"] },
      { name: "tasks", fields: ["title", "done"] },
    ],
    pages: [
      { path: "/", screen: "Home", menu: "Home" },
      { path: "/board", screen: "TaskBoard" },
      { path: "/notes", screen: "NotePage" },
      { path: "/panel", screen: "PanelPage" },
      { path: "/tasks", screen: "TaskPage", menu: "To do" },
    ],
    screens: [],
    shells: ["Layout"],
    counts: { components: 3, dataOperations: 4, assemblies: 0 },
  });
  // The modules and exports stay beside it.
  expect(h.states[0]!.program).toMatchObject({
    modules: expect.arrayContaining(["src/tasks.tsx"]),
    exports: expect.arrayContaining(["TaskPage"]),
  });
  // The graph is read once for the turn, and its answers see the same state.
  expect(h.applicationGraph).toHaveBeenCalledTimes(1);
  for (const state of h.states) expect(state.application).toEqual(h.states[0]!.application);
});

test("a project of components alone has only counts", async () => {
  const h = await elementEditHarness({
    files: [
      {
        path: "src/app.tsx",
        source:
          "function Card() { return <p>Hi</p>; }\nexport function App() { return <main><h1>Projects</h1><Card /></main>; }\n",
      },
    ],
    graph: "derive",
    picks: { "edit-target": /^JSX element <h1> /u },
  });
  const outcome = await h.run();
  expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
  expect(h.states[0]!.application).toEqual({
    collections: [],
    pages: [],
    screens: [],
    shells: [],
    counts: { components: 2, dataOperations: 0, assemblies: 0 },
  });
  expect(h.states[0]!.program).toMatchObject({ exports: expect.arrayContaining(["App"]) });
});

test("the overview is cut to its byte budget, in collections-first order, and says how many entries it left out", async () => {
  const entries = async (count: number) => {
    const h = await elementEditHarness({
      files: COLLECTIONS_ONLY(count),
      graph: "derive",
      picks: { "edit-target": /^JSX element <h1> /u },
    });
    await h.run();
    return h;
  };
  const whole = applicationOf(await entries(1))!;
  expect(whole).not.toHaveProperty("omitted");
  const others = whole.pages.length + whole.screens.length + whole.shells.length;
  const many = await entries(400);
  const cut = applicationOf(many)!;
  expect(cut.omitted).toBe(400 + others - cut.collections.length);
  // The kept entries are a prefix of graph order, which sorts collections by name.
  expect(cut.collections.map((collection) => collection.name)).toEqual(
    Array.from({ length: 400 }, (_, index) => `c${index}`)
      .sort()
      .slice(0, cut.collections.length),
  );
  expect(cut.collections.length).toBeGreaterThan(0);
  expect(cut.counts).toEqual(whole.counts);
  expect(Buffer.byteLength(JSON.stringify(cut))).toBeLessThanOrEqual(
    APPLICATION_OVERVIEW_MAX_BYTES,
  );

  // A state that leaves little room under the state-plus-question limit gets a quarter of that room.
  const long = await elementEditHarness({
    files: COLLECTIONS_ONLY(400),
    graph: "derive",
    message: `rename it to "Go" ${"and ".repeat(9000)}`,
    picks: { "edit-target": /^JSX element <h1> /u },
  });
  await long.run();
  const tight = applicationOf(long)!;
  const { application: _application, ...bare } = long.states[0]!;
  const room =
    2 *
    (CLASSIFIER_CONFIGURATION.maxStateAndQuestionTokens -
      Math.ceil(Buffer.byteLength(JSON.stringify(bare)) / 2));
  expect(Buffer.byteLength(JSON.stringify(tight))).toBeLessThanOrEqual(room / 4);
  expect(room / 4).toBeLessThan(APPLICATION_OVERVIEW_MAX_BYTES);
  expect(tight.omitted).toBeGreaterThan(cut.omitted!);
});

test("the overview takes no room a question needs: a request that does not fit beside it is sent without it", async () => {
  const files = COLLECTIONS_ONLY(400);
  const run = async (graph: "derive" | undefined, maxStateAndQuestionTokens: number) => {
    const h = await elementEditHarness({
      files,
      graph,
      picks: { "edit-target": /^JSX element <h1> /u },
      limits: { maxStateAndQuestionTokens },
    });
    return { h, outcome: await h.run() };
  };
  // The smallest state-plus-question limit at which the turn fits without the graph: one of its questions just fits there.
  let low = 1000,
    high = CLASSIFIER_CONFIGURATION.maxStateAndQuestionTokens;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if ((await run(undefined, middle)).outcome.next.kind === "done") high = middle;
    else low = middle + 1;
  }
  const plain = await run(undefined, low);
  expect(plain.outcome.next).toEqual({ kind: "done" });
  // With the overview the same turn fits: the request whose question just fits goes without it, the others with it.
  const { h, outcome } = await run("derive", low);
  expect([outcome.next, outcome.summary]).toEqual([plain.outcome.next, plain.outcome.summary]);
  expect(h.states.some((state) => "application" in state)).toBe(true);
  expect(h.states.some((state) => !("application" in state))).toBe(true);
});

test("a program target and a graph that cannot be read have no overview", async () => {
  const program = await elementEditHarness({
    files: PROGRAM_FILES,
    program: true,
    graph: "derive",
    message: "remove the heading",
    changes: ["remove"],
    picks: { "edit-target": /JSX element <h1> /u },
  });
  const outcome = await program.run();
  expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
  for (const state of program.states) expect(state).not.toHaveProperty("application");
  expect(program.applicationGraph).not.toHaveBeenCalled();
  for (const graph of [undefined, "refused", "fault", "basis"] as const) {
    const h = await scopeHarness([], { graph, picks: { "edit-target": /^JSX element <h1> /u } });
    await h.run();
    for (const state of h.states) expect(state, String(graph)).not.toHaveProperty("application");
    expect(h.states[0]).toHaveProperty("program");
  }
});

test("a reply to a pending form is classified with the overview its question was", async () => {
  const h = await scopeHarness([/page at \/tasks,/u], {
    picks: {
      "edit-target-scoped": { tie: [/^JSX element <button> /u, /^JSX element <span> /u] },
      "edit-target": /^JSX element <h1> /u,
    },
  });
  const asked = await h.run();
  const overview = h.states[0]!.application;
  expect(overview).toBeDefined();
  const before = h.sent().length;
  const widened = await h.answer(asked, { value: { targets: ["not-listed"] } });
  expect(widened.summary).toBe('Changed "Welcome" <h1> in Home (src/home.tsx): text: "Go"');
  expect(h.sent().length).toBeGreaterThan(before);
  for (const state of h.states.slice(before)) expect(state.application).toEqual(overview);
  // A reply that settles on a pick sends later questions with it too.
  const picked = await h.answer(asked, {
    value: { targets: [switchesOf(asked).key('"Add task" <button> in TaskPage (src/tasks.tsx)')] },
  });
  expect(picked.next, picked.summary).toEqual({ kind: "done" });
  for (const state of h.states.slice(before)) expect(state.application).toEqual(overview);
  expect(h.states.length).toBeGreaterThan(before + 1);
});

test("a trace too large for its bound keeps the scope's counts, and the decoder reads them", () => {
  const scope = {
    asked: true,
    nodes: 40,
    questions: 31,
    yes: Array.from({ length: 32 }, (_, index) => `collection:c${index}`),
    yesCount: 33,
    closure: 12,
    widened: { reason: "none" },
  };
  const question = (index: number) => ({
    id: `q${index}`,
    group: "edit",
    label: "x".repeat(4000),
    type: "noul",
    used: true,
  });
  const trace = {
    format: 1,
    spelling: { enabled: false, changes: [], asked: 0, failed: false, ties: [] },
    spans: { count: 0, omitted: 0, numbers: 0, dates: 0 },
    constructions: [],
    requests: [],
    questions: Array.from({ length: 120 }, (_, index) => question(index)),
    questionCount: 120,
    selected: [],
    interpretations: [],
    problems: [],
    scope,
    outcome: "done",
  };
  const bounded = boundedTrace(trace as never) as {
    readonly scope: unknown;
    readonly questions?: unknown;
    readonly truncated: true;
  };
  expect(bounded).not.toHaveProperty("questions");
  expect(bounded.scope).toEqual({ ...scope, yes: [] });
  expect(ownHelmClassifierTraceV1(bounded).scope).toEqual({ ...scope, yes: [] });
  // Within the bound the trace is as recorded, its nodes listed.
  expect(
    ownHelmClassifierTraceV1(boundedTrace({ ...trace, questions: [] } as never)).scope,
  ).toEqual(scope);
});

// Component placement on overflow: when every
// component would not fit one Choice, the scope round is asked on its own and `resolve_target` offers
// the closure's components. SCOPE_FILES has nine components; six options per Choice hold five beside "none".

/** A request for a new Banner over `SCOPE_FILES`; `about` are the scope nodes answered yes, `limits` the client's. */
const placeHarness = (
  about: readonly RegExp[],
  more: Parameters<typeof elementEditHarness>[0] = {},
) =>
  scopeHarness(about, {
    message: "add a banner",
    ...more,
    picks: { q1: "new", ...more.picks },
    said: [[/building block: Banner \(A banner\)/u, 1], ...(more.said ?? [])],
  });
const NARROW = { maxChoiceOptions: 6 };
const TASKS_PAGE = /page at \/tasks,/u;
const placedIn = (h: {
  readonly mutate: {
    readonly mock: { readonly calls: readonly (readonly [unknown, MutateRequest])[] };
  };
}) =>
  (h.mutate.mock.calls[0]![1].templateFills?.[0] as { readonly placement?: unknown } | undefined)
    ?.placement;

test("component placement over the Choice limit asks the scope round on its own and offers the closure's components", async () => {
  const h = await placeHarness([TASKS_PAGE], {
    limits: NARROW,
    picks: { target: /^component TaskPage /u },
  });
  const outcome = await h.run();
  expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
  expect(h.sent().slice(-2)).toEqual([SCOPE_IDS, ["target"]]);
  // The page at /tasks reaches its screen and its layout's shell.
  expect(criteriaOf(h, "target").map((text) => text.split("\n")[0])).toEqual([
    "component Layout in src/layout.tsx:",
    "component TaskPage in src/tasks.tsx:",
    expect.stringMatching(/^None/u),
  ]);
  expect(placedIn(h)).toEqual({
    kind: "jsx",
    parent: { kind: "component", path: "src/tasks.tsx", name: "TaskPage" },
    placement: { kind: "last" },
  });
  expect(scopeOf(outcome)).toEqual({
    asked: true,
    nodes: 8,
    questions: 8,
    yes: ["route:/tasks"],
    yesCount: 1,
    closure: 5,
  });
});

test("a resumed placement answer is read against the same narrowed list, its scope answers recalled", async () => {
  const h = await placeHarness([TASKS_PAGE], {
    limits: NARROW,
    picks: { target: { tie: [/^component TaskPage /u, /^component Layout /u] } },
  });
  const asked = await h.run();
  expect(asked.next, asked.summary).toEqual({ kind: "pending" });
  const sent = h.sent().length;
  const chosen = optionsOf(asked).find((option) => option.label === "Layout")!;
  const placed = await h.answer(asked, { option: chosen.key });
  expect(placed.next, placed.summary).toEqual({ kind: "done" });
  expect(h.sent().slice(sent)).toEqual([]);
  expect(placedIn(h)).toEqual({
    kind: "jsx",
    parent: { kind: "component", path: "src/layout.tsx", name: "Layout" },
    placement: { kind: "last" },
  });
  expect(scopeOf(placed)).toMatchObject({ asked: true, yes: ["route:/tasks"] });
});

test("a narrowed none reruns over every component, which refuses KST_RESOLVE_TARGET_TOO_MANY_OPTIONS as before the scope", async () => {
  const h = await placeHarness([TASKS_PAGE], { limits: NARROW, picks: { target: "none" } });
  const outcome = await h.run();
  expect(outcome.next).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_RESOLVE_TARGET_TOO_MANY_OPTIONS",
      repair: { id: "narrow-resolve-target", params: { limit: 5, actual: 8 } },
    },
  });
  // The rerun refuses before asking: the narrowed question is the only one.
  expect(h.sent().filter((ids) => ids.includes("target"))).toHaveLength(1);
  expect(scopeOf(outcome)).toMatchObject({
    asked: true,
    yes: ["route:/tasks"],
    widened: { reason: "none" },
  });
  expect(h.mutate).not.toHaveBeenCalled();

  // A closure that widens and a graph read that falls back offer every component, traced.
  const dynamic = await placeHarness([/page at \/panel,/u], { limits: NARROW });
  const widened = await dynamic.run();
  expect(widened.next).toMatchObject({
    kind: "refused",
    diagnostic: { code: "KST_RESOLVE_TARGET_TOO_MANY_OPTIONS" },
  });
  expect(scopeOf(widened)).toMatchObject({ asked: true, widened: { reason: "dynamic-component" } });
  const without = await placeHarness([TASKS_PAGE], { limits: NARROW, graph: "fault" });
  const fallback = await without.run();
  expect(fallback.next).toMatchObject({
    kind: "refused",
    diagnostic: { code: "KST_RESOLVE_TARGET_TOO_MANY_OPTIONS" },
  });
  expect(scopeOf(fallback)).toEqual({
    asked: false,
    fallback: { reason: "fault" },
    nodes: 0,
    questions: 0,
    yes: [],
    yesCount: 0,
  });
  expect(
    without
      .sent()
      .flat()
      .some((id) => id.startsWith("scope:")),
  ).toBe(false);
});

test("a replay that resumes another question describes placement by the turn's request, not by the reply", async () => {
  const fresh = await placeHarness([], { picks: { target: /^component TaskPage /u } });
  expect((await fresh.run()).next).toEqual({ kind: "done" });
  // The first turn ends on a tied request kind; the reply's text is a component's name, which resolve_target would take as an exact name.
  const h = await placeHarness([], {
    picks: {
      q1: { tie: [/^A new request/u, /^Changes something/u] },
      target: /^component TaskPage /u,
    },
  });
  const asked = await h.run();
  expect(asked.pending!.state).toMatchObject({ kind: "tie", question: "q1" });
  const placed = await h.answer(asked, { option: "new" }, { message: "Layout" });
  expect(placed.next, placed.summary).toEqual({ kind: "done" });
  expect(placedIn(h)).toEqual(placedIn(fresh));
  expect(placedIn(h)).toEqual({
    kind: "jsx",
    parent: { kind: "component", path: "src/tasks.tsx", name: "TaskPage" },
    placement: { kind: "last" },
  });
});

test("a graph read that fails is traced once wherever the turn read it, beside a round skipped for another reason", async () => {
  // A new part within the Choice limit reads the graph only for the overview.
  const placed = await placeHarness([], {
    graph: "fault",
    picks: { target: /^component TaskPage /u },
  });
  const outcome = await placed.run();
  expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
  expect(scopeOf(outcome)).toEqual({
    asked: false,
    fallback: { reason: "fault" },
    nodes: 0,
    questions: 0,
    yes: [],
    yesCount: 0,
  });
  // A Helm pick skips the round; the refused read is still said, once.
  const page = await pageOf(SCOPE_FILES, {
    route: "/tasks",
    picks: [{ at: ["<button>"], text: "Add task" }],
    mounted: [["src/tasks.tsx", "TaskPage"]],
  });
  const picked = await scopeHarness([], {
    graph: "refused",
    picks: {
      "edit-page": /^The page \/notes/u,
      "edit-target-selected": "none",
      "edit-target": /^JSX element <button> /u,
    },
  });
  const both = await picked.run({ page });
  expect(both.next, both.summary).toEqual({ kind: "done" });
  expect(scopeOf(both)).toMatchObject({
    asked: false,
    skipped: "helm-picks",
    fallback: { reason: "refused", code: "KST_WORKING_DRAFT_PENDING" },
    page: { via: "source" },
  });
});

test("component placement within the Choice limit asks no scope round", async () => {
  const h = await placeHarness([TASKS_PAGE], { picks: { target: /^component TaskPage /u } });
  const outcome = await h.run();
  expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
  expect(
    h
      .sent()
      .flat()
      .some((id) => id.startsWith("scope:")),
  ).toBe(false);
  expect(criteriaOf(h, "target")).toHaveLength(9);
  expect(scopeOf(outcome)).toBeUndefined();
  // Round 1's overview reads the graph once; placement reads it no more.
  expect(h.applicationGraph).toHaveBeenCalledTimes(1);
});

// Last in the file: it reads what the turns above sent over the request port.
test("the turns above send observe, mutate and every host read over the request port as structured clones", () => {
  expect([...crossedClassifierMembers()]).toEqual(
    expect.arrayContaining([
      "observe",
      "mutate",
      "instances",
      "assemblies",
      "applicationGraph",
      "templates",
    ]),
  );
});
