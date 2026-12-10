/**
 * Classifier evaluation replay: seed cases replayed with scripted answers through the real
 * controller, client, program service and source target, and the classified report. Each
 * miss class is proven by `classify()` over a constructed outcome against a seed case's acceptable
 * set; a replay costs a fresh program service, so only the plumbing is replayed.
 */
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  classify,
  fillValueMatches,
  CLASSIFIER_EVAL_MISS_CLASSES,
  normalizeExpression,
  offeredFor,
  type ClassifierEvalObserved,
} from "./classifier-eval/classify.js";
import { ownClassifierEvalCorpus } from "./classifier-eval/corpus.js";
import {
  replayClassifierEvalCorpus,
  summarizeClassifierEvalReport,
} from "./classifier-eval/replay.js";
import { ownClassifierEvalScripts, scriptedClassifierClient } from "./classifier-eval/scripted.js";
import type {
  ClassifierChildPlan,
  ClassifierFill,
  ClassifierSlot,
} from "@karst/classifier/construction-pool";
import { buildClassifierSpanPool } from "@karst/classifier/spans";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures/classifier-eval");
const read = async (name: string): Promise<unknown> =>
  JSON.parse(await readFile(join(FIXTURES, name), "utf8"));

describe("Classifier evaluation replay", () => {
  it("replays a seed case with its scripted answers through the real controller and reports it", async () => {
    const corpus = ownClassifierEvalCorpus(await read("seed-corpus.json"));
    const scripts = ownClassifierEvalScripts(await read("seed-scripts.json"));
    // A missing-slot case: the controller asks, and the asked label is read from its real question.
    const report = await replayClassifierEvalCorpus(corpus, {
      mode: "scripted",
      only: ["missing-status-value"],
      clientFor: (row) => scriptedClassifierClient(scripts.scripts[row.id]!),
    });
    expect(report).toMatchObject({
      format: "karst-classifier-eval-report-v1",
      run: {
        mode: "scripted",
        model: "jev-1.13.0",
        spellCheck: false,
        corpus: { format: "karst-classifier-eval-corpus-v1", cases: 1 },
      },
      totals: { cases: 1, pass: 1, miss: 0, skipped: 0, error: 0 },
    });
    const [row] = report.cases;
    expect(row).toMatchObject({
      id: "missing-status-value",
      status: "pass",
      matched: 0,
      observed: { kind: "asked", label: "rowActions[0]/value" },
    });
    expect(row!.requests.length).toBeGreaterThan(0);
    expect(report.totals.categories["missing-slot"]).toEqual({
      cases: 1,
      pass: 1,
      miss: 0,
      skipped: 0,
      error: 0,
    });
    const summary = summarizeClassifierEvalReport(report);
    expect(summary).toContain("Pass 1 · miss 0 · skipped 0 · error 0");
    for (const name of CLASSIFIER_EVAL_MISS_CLASSES) expect(summary).toContain(`| ${name} | 0 |`);
    expect(summary).toContain("| missing-status-value |");
    // The classifier's outcomes against the acceptable sets only: no comparison with Pi or another model.
    expect(Object.keys(report.totals).sort()).toEqual([
      "cases",
      "categories",
      "classes",
      "error",
      "miss",
      "pass",
      "skipped",
    ]);
  }, 120_000);

  it("classifies each miss class from an observed outcome against a seed case's acceptable set", async () => {
    const corpus = ownClassifierEvalCorpus(await read("seed-corpus.json"));
    const acceptable = (id: string) => corpus.cases.find((row) => row.id === id)!.acceptable;
    const list = (collection: string, fills: Record<string, unknown> = {}) => ({
      template: { library: "RecordList" },
      fills: { collection: { kind: "literal", value: collection }, ...fills },
    });
    const built = (fills: readonly unknown[]) =>
      ({ kind: "built", status: "done", summary: "s", fills }) as ClassifierEvalObserved;
    const reachable = () => ({ reachable: true as const, unchecked: [] });
    // The construction pool offers no KanbanBoard.
    const noKanban = (target: Parameters<typeof offeredFor>[0]) =>
      offeredFor(
        target,
        { constructions: [], identifiers: [], skipped: [] },
        buildClassifierSpanPool("a kanban board of tasks"),
      );
    const verdicts: [string, ClassifierEvalObserved, typeof reachable | typeof noKanban][] = [
      [
        "covered-banner-text",
        built([
          {
            template: { project: { path: "src/banner-template.tsx", export: "Banner" } },
            fills: { text: { kind: "literal", value: "Welcome" } },
          },
        ]),
        reachable,
      ],
      ["covered-projects-and-tasks", built([list("projects")]), reachable],
      [
        "covered-project-cards",
        { kind: "asked", summary: "s", label: "presentation", question: "q" },
        reachable,
      ],
      [
        "covered-kanban",
        {
          kind: "refused",
          summary: "s",
          handoff: false,
          code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
          reason: "leftover",
          part: "kanban board",
          fills: [],
        },
        noKanban,
      ],
      [
        "covered-no-component",
        {
          kind: "fault",
          summary: "s",
          code: "KST_CLASSIFIER_CONTROLLER_FAILED",
          reason: "no-placement",
        },
        reachable,
      ],
      ["out-email", built([list("projects")]), reachable],
    ];
    const classified = Object.fromEntries(
      await Promise.all(
        verdicts.map(
          async ([id, observed, offered]) =>
            [id, await classify(acceptable(id), observed, offered)] as const,
        ),
      ),
    );
    expect(classified).toEqual({
      "covered-banner-text": {
        status: "miss",
        class: "wrong-pick",
        detail: "src/banner-template.tsx#Banner.text",
      },
      "covered-projects-and-tasks": {
        status: "miss",
        class: "dropped-requirement",
        detail: "construction RecordList",
      },
      "covered-project-cards": {
        status: "miss",
        class: "unnecessary-handoff-or-question",
        detail: "asked about presentation",
      },
      "covered-kanban": {
        status: "miss",
        class: "candidate-not-offered",
        detail: "catalog: KanbanBoard: the template is not in the construction pool",
      },
      "covered-no-component": {
        status: "miss",
        class: "controller-fault",
        detail: "KST_CLASSIFIER_CONTROLLER_FAILED no-placement: s",
      },
      "out-email": {
        status: "miss",
        class: "false-approval",
        detail: "built and reported done; acceptable: refuse",
      },
    });
    // One case per class.
    expect(
      Object.values(classified)
        .map((verdict) => (verdict.status === "miss" ? verdict.class : verdict.status))
        .sort(),
    ).toEqual([...CLASSIFIER_EVAL_MISS_CLASSES].sort());
    // Each acceptable kind passes when the outcome matches it.
    expect(
      await classify(
        acceptable("covered-two-tables"),
        built([list("tasks"), list("projects")]),
        reachable,
      ),
    ).toEqual({ status: "pass", matched: 0 });
    expect(
      await classify(
        acceptable("out-burndown"),
        {
          kind: "refused",
          summary: "s",
          handoff: true,
          code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
          reason: "leftover",
          part: "a Burndown Chart",
          fills: [],
        },
        reachable,
      ),
    ).toEqual({ status: "pass", matched: 0 });
    expect(
      await classify(
        acceptable("ambiguous-items"),
        { kind: "asked", summary: "s", label: "collection", question: "q" },
        reachable,
      ),
    ).toEqual({ status: "pass", matched: 0 });
  });

  it("checks a dropped child against the offered candidates, including a server filter", async () => {
    const corpus = ownClassifierEvalCorpus(await read("seed-corpus.json"));
    const scripts = ownClassifierEvalScripts(await read("seed-scripts.json"));
    const archive = scripts.scripts["covered-archive-list"]!;
    // The classifier ends the row-action list immediately: the target (sort, filter and action) is offered, so
    // the miss is the dropped action, not a catalog gap.
    const dropped = {
      ...archive,
      rules: [
        {
          question:
            "RecordList of projects:.*Which item does the request ask for at rowActions\\[0\\]",
          pick: "end",
        },
        ...archive.rules!,
      ],
    };
    const report = await replayClassifierEvalCorpus(corpus, {
      mode: "scripted",
      only: ["covered-archive-list"],
      clientFor: () => scriptedClassifierClient(dropped),
    });
    expect(report.cases[0]).toMatchObject({
      status: "miss",
      class: "dropped-requirement",
      detail: "RecordList.rowActions[0]",
    });
    // A filter operand the message never states (3) is not offered: a gap, not the classifier's pick.
    const row = corpus.cases.find((item) => item.id === "covered-archive-list")!;
    const build = row.acceptable[0] as Extract<(typeof row.acceptable)[number], { kind: "build" }>;
    const unstated = {
      ...row,
      acceptable: [
        {
          kind: "build" as const,
          fills: [
            {
              ...build.fills[0]!,
              fills: {
                ...build.fills[0]!.fills,
                where: {
                  kind: "literal" as const,
                  value: { status: { equals: "archived" }, priority: { greater_than_equal: 3 } },
                },
              },
            },
          ],
        },
      ],
    };
    const gap = await replayClassifierEvalCorpus(
      { ...corpus, cases: [unstated] },
      { mode: "scripted", clientFor: () => scriptedClassifierClient(archive) },
    );
    expect(gap.cases[0]).toMatchObject({
      status: "miss",
      class: "candidate-not-offered",
      detail: expect.stringMatching(/^grammar: RecordList.where/u),
    });
  }, 120_000);

  it("names a catalog gap only when every acceptable outcome is a build", async () => {
    const corpus = ownClassifierEvalCorpus(await read("seed-corpus.json"));
    const row = corpus.cases.find((item) => item.id === "covered-kanban")!;
    const kanban = row.acceptable[0]!;
    // A question is also acceptable: the unreachable build is dropped, a refusal is judged against
    // the question, and the gap stays in the detail.
    const report = await replayClassifierEvalCorpus(
      { ...corpus, cases: [{ ...row, acceptable: [kanban, { kind: "ask" }] }] },
      { mode: "scripted", clientFor: () => scriptedClassifierClient({ leftover: "kanban board" }) },
    );
    expect(report.cases[0]).toMatchObject({
      status: "miss",
      class: "unnecessary-handoff-or-question",
      detail: expect.stringMatching(
        /^refused \(leftover: "kanban board"\); unreachable build dropped \(catalog: KanbanBoard: the template is not in the construction pool\)$/u,
      ),
    });
  }, 120_000);

  it("surfaces reachability the enumeration cap left unchecked", async () => {
    const target = [
      {
        template: { library: "RecordList" },
        fills: { collection: { kind: "literal" as const, value: "tasks" } },
      },
    ];
    const verdict = await classify(
      [{ kind: "build", fills: target }],
      {
        kind: "built",
        status: "approval",
        summary: "s",
        fills: [
          {
            template: { library: "RecordList" },
            fills: { collection: { kind: "literal", value: "projects" } },
          },
        ],
      },
      () => ({ reachable: true, unchecked: ["RecordList.filter"] }),
    );
    expect(verdict).toEqual({
      status: "miss",
      class: "wrong-pick",
      detail:
        "RecordList.collection; reachability unchecked (conjunction over the enumeration cap): RecordList.filter",
    });
    expect(
      await classify(
        [{ kind: "refuse" }],
        { kind: "built", status: "approval", summary: "s", fills: [] },
        () => ({ reachable: true, unchecked: [] }),
      ),
    ).toEqual({
      status: "miss",
      class: "false-approval",
      detail: "built and awaiting save approval; acceptable: refuse",
    });
  });

  it("reports a pi-fill label and the case's provenance", async () => {
    const corpus = ownClassifierEvalCorpus(await read("seed-corpus.json"));
    const row = corpus.cases.find((item) => item.id === "covered-two-tables")!;
    const extracted = {
      ...row,
      id: "pi-case",
      category: "extracted" as const,
      source: {
        kind: "pi-session" as const,
        session: "s.jsonl",
        entryId: "u1",
        calls: [],
        otherMutations: [],
        label: "pi-fill" as const,
        notes: ["1 earlier classifier record(s) left out of the conversation"],
      },
    };
    const report = await replayClassifierEvalCorpus(
      { ...corpus, cases: [row, extracted] },
      {
        mode: "scripted",
        clientFor: () =>
          scriptedClassifierClient({ members: ["RecordList of projects", "RecordList of tasks"] }),
      },
    );
    expect(report.cases.map((item) => [item.id, item.label, item.status])).toEqual([
      ["covered-two-tables", "hand-written", "pass"],
      ["pi-case", "pi-fill", "pass"],
    ]);
    expect(report.cases[0]).not.toHaveProperty("provenance");
    expect(report.cases[1]!.provenance).toEqual({
      notes: ["1 earlier classifier record(s) left out of the conversation"],
      otherMutations: [],
    });
    const summary = summarizeClassifierEvalReport(report);
    expect(summary).toContain("| pi-case * | extracted | pi-fill | pass |");
    expect(summary).toContain("not a measure of agreement between the classifier and Pi");
  }, 120_000);

  it("skips unlabelled cases, cases without a rebuildable basis and cases without a script", async () => {
    const corpus = ownClassifierEvalCorpus(await read("seed-corpus.json"));
    const basis = corpus.bases["projects-tasks"]!;
    const row = corpus.cases.find((item) => item.id === "out-question")!;
    const report = await replayClassifierEvalCorpus(
      {
        ...corpus,
        bases: { ...corpus.bases, lost: { ...basis, app: null } },
        cases: [
          { ...row, id: "unlabelled", acceptable: [] },
          { ...row, id: "lost", basis: "lost" },
          { ...row, id: "unscripted" },
        ],
      },
      {
        mode: "scripted",
        clientFor: (item) =>
          item.id === "unscripted" ? undefined : scriptedClassifierClient({ kind: "unsupported" }),
      },
    );
    expect(report.cases.map((item) => [item.id, item.status, item.detail?.split(":")[0]])).toEqual([
      ["unlabelled", "skipped", "unlabelled"],
      ["lost", "skipped", "basis-unavailable"],
      ["unscripted", "skipped", "no scripted answers for this case"],
    ]);
    expect(report.totals).toMatchObject({ cases: 3, skipped: 3 });
  }, 120_000);

  it("reports a script naming no existing option as an error, not a miss", async () => {
    const corpus = ownClassifierEvalCorpus(await read("seed-corpus.json"));
    const report = await replayClassifierEvalCorpus(corpus, {
      mode: "scripted",
      only: ["out-burndown"],
      clientFor: () => scriptedClassifierClient({ leftover: "no such span" }),
    });
    expect(report.cases[0]).toMatchObject({
      status: "error",
      detail: expect.stringContaining("scripted answers: scripted classifier: no option"),
    });
    expect(report.totals.error).toBe(1);
  }, 120_000);
});

describe("Classifier evaluation corpus", () => {
  it("refuses a malformed corpus naming the field", async () => {
    const corpus = (await read("seed-corpus.json")) as { cases: Record<string, unknown>[] };
    const mutate = (change: (row: Record<string, unknown>) => Record<string, unknown>) => () =>
      ownClassifierEvalCorpus({ ...corpus, cases: [change({ ...corpus.cases[0]! })] });
    expect(mutate((row) => ({ ...row, basis: "missing" }))).toThrow(
      /corpus.cases\[0\].basis: names no basis missing/u,
    );
    expect(mutate((row) => ({ ...row, extra: 1 }))).toThrow(/unknown key extra/u);
    expect(mutate((row) => ({ ...row, acceptable: [{ kind: "build", fills: [] }] }))).toThrow(
      /must name at least one fill/u,
    );
    expect(() => ownClassifierEvalCorpus({ ...corpus, format: "v0" })).toThrow(/corpus.format/u);
  });

  it("compares expressions modulo whitespace, parentheses, quotes and parameter names", () => {
    expect(normalizeExpression("(project) => project.status === 'archived'")).toBe(
      normalizeExpression('(row) => (row.status === "archived")'),
    );
    expect(normalizeExpression('(row) => row.status === "active"')).not.toBe(
      normalizeExpression('(row) => row.status === "archived"'),
    );
  });
});

describe("Classifier evaluation reachability", () => {
  const slot = { slot: "value", path: "value", doc: null, required: true };
  const literal = (
    value: Extract<ClassifierFill, { kind: "literal" }>["value"],
  ): ClassifierFill => ({ kind: "literal", value });
  const offered = (
    question: ClassifierSlot,
    value: ClassifierFill,
    request = "archived projects with priority 3 to 9",
  ) =>
    offeredFor(
      [{ template: { library: "RecordList" }, fills: { value } }],
      {
        constructions: [
          {
            id: "c0",
            template: { library: "RecordList" },
            name: "RecordList",
            description: null,
            roles: [],
            fixed: {},
            slots: [question],
          },
        ],
        identifiers: [],
        skipped: [],
      },
      buildClassifierSpanPool(request),
    );

  it("scores server filters against the actual conditions and request operands", async () => {
    const question: ClassifierSlot = {
      ...slot,
      kind: "where",
      fields: [
        { name: "status", kind: "enum", required: true, values: ["active", "archived"] },
        { name: "priority", kind: "number", required: false },
      ],
    };
    expect(
      await offered(
        question,
        literal({
          status: { equals: "archived" },
          priority: { greater_than_equal: 3, less_than_equal: 9 },
        }),
      ),
    ).toEqual({ reachable: true, unchecked: [] });
    expect(
      await offered(
        question,
        literal({ status: { in: ["active", "archived"] }, priority: { exists: false } }),
      ),
    ).toEqual({ reachable: true, unchecked: [] });
    for (const value of [
      literal({ priority: { equals: 7 } }),
      literal({ status: { equals: "unknown" } }),
      literal({ priority: { greater_than: 3 } }),
    ]) {
      expect(await offered(question, value)).toMatchObject({ reachable: false, gap: "grammar" });
    }
  });

  it("loads child-list candidates at their positions and checks dependent fills", async () => {
    const positions: number[] = [];
    const child: ClassifierChildPlan = {
      template: { library: "SetFieldAction" },
      name: "SetFieldAction",
      description: null,
      fixed: {},
      slots: [],
      deferred: true,
      load: async (index) => {
        positions.push(index);
        return {
          ...child,
          load: undefined,
          slots: [
            {
              ...slot,
              kind: "choice",
              options: [
                {
                  label: "status",
                  criterion: "status",
                  fill: literal("status"),
                  dependents: [
                    {
                      ...slot,
                      slot: "next",
                      path: "next",
                      kind: "choice",
                      options: [
                        { label: "archived", criterion: "archived", fill: literal("archived") },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        };
      },
    };
    const question: ClassifierSlot = { ...slot, kind: "child-list", children: [child] };
    const item = {
      template: child.template,
      fills: { value: literal("status"), next: literal("archived") },
    };
    expect(await offered(question, { kind: "child-list", items: [item, item] })).toEqual({
      reachable: true,
      unchecked: [],
    });
    expect(positions).toEqual([0, 1]);
    expect(
      await offered(question, {
        kind: "child-list",
        items: [{ ...item, fills: { value: literal("status"), next: literal("missing") } }],
      }),
    ).toMatchObject({
      reachable: false,
      gap: "catalog",
      detail: expect.stringContaining("value[0].next"),
    });
    expect(
      await offered(question, { kind: "child-list", items: [item, item, item, item] }),
    ).toMatchObject({ reachable: false, detail: expect.stringContaining("end position") });
  });

  it("compares ordered child lists with unlisted child fills unconstrained", () => {
    const child = {
      template: { library: "SetFieldAction" },
      fills: { value: literal("archived") },
    };
    const other = { template: { library: "RemoveRecordAction" }, fills: {} };
    const expected: ClassifierFill = { kind: "child-list", items: [child, other] };
    expect(
      fillValueMatches(expected, {
        kind: "child-list",
        items: [
          { ...child, fills: { ...child.fills, rowId: { kind: "scope-binding", name: "rowId" } } },
          other,
        ],
      }),
    ).toBe(true);
    expect(fillValueMatches(expected, { kind: "child-list", items: [other, child] })).toBe(false);
    expect(fillValueMatches(expected, { kind: "child-list", items: [child] })).toBe(false);
  });

  it("checks row-key details and the field order offered by membership questions", async () => {
    const question: ClassifierSlot = {
      ...slot,
      kind: "row-keys",
      key: "key",
      fields: [{ name: "status" }, { name: "priority" }],
      shape: {
        kind: "array",
        members: [
          { name: "key", type: "string", required: true },
          { name: "header", type: "string", required: true },
        ],
      },
    };
    expect(
      await offered(
        question,
        literal([
          { key: "status", header: "status" },
          { key: "priority", header: "priority" },
        ]),
      ),
    ).toEqual({ reachable: true, unchecked: [] });
    expect(
      await offered(question, literal([{ key: "priority" }, { key: "status" }])),
    ).toMatchObject({ reachable: false, gap: "catalog" });
    expect(
      await offered(
        { ...question, shape: { ...question.shape, kind: "object" } },
        literal({ key: "priority", header: "not in request" }),
      ),
    ).toMatchObject({ reachable: false, gap: "catalog" });
    expect(
      await offered(
        { ...question, shape: { ...question.shape, kind: "object" } },
        literal({ key: "priority", header: "priority" }),
      ),
    ).toEqual({ reachable: true, unchecked: [] });
  });
});
