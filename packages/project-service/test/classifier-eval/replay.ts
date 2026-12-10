// The replay tool: runs the classifier controller once per corpus case
// on its rebuilt basis, with scripted answers (deterministic, CI) or the live classifier client (human
// evaluator only), and classifies every miss. It reports the classifier's outcomes against the acceptable
// sets only; it computes no comparison with Pi or any other model.
import { createHash } from "node:crypto";

import {
  CLASSIFIER_CONVERSATION_BUDGET_BYTES,
  type ClassifierConversationEntry,
} from "@karst/classifier/conversation";
import {
  DEFAULT_CLASSIFIER_PROVIDER,
  defaultClassifierModel,
  type ClassifierClient,
  type ClassifierRequest,
} from "@karst/classifier/client";
import {
  buildClassifierConstructionPool,
  type ClassifierCatalogPort,
} from "@karst/classifier/construction-pool";
import {
  createClassifierController,
  type ClassifierCatalogOpener,
} from "@karst/classifier/controller";
import { classifierHost, programClassifierCatalog } from "../helpers/classifier-catalog.js";
import { buildClassifierSpanPool } from "@karst/classifier/spans";
import { PROGRAM_GENERATION_CANNOT_ASK, type ClassifierTurnOutcome } from "@karst/classifier/turn";
import {
  classify,
  CLASSIFIER_EVAL_MISS_CLASSES,
  observeOutcome,
  offeredFor,
  type ClassifierEvalMissClass,
  type ClassifierEvalObserved,
} from "./classify.js";
import {
  CLASSIFIER_EVAL_CATEGORIES,
  type ClassifierEvalCase,
  type ClassifierEvalCategory,
  type ClassifierEvalCorpus,
} from "./corpus.js";
import { createClassifierEvalFixture, type ClassifierEvalFixture } from "./fixture.js";
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../../src/session-catalog-values.js";

const CLASSIFIER_EVAL_REPORT_FORMAT = "karst-classifier-eval-report-v1" as const;
const SESSION = "classifier-eval";

type ClassifierEvalCaseStatus = "pass" | "miss" | "skipped" | "error";

interface ClassifierEvalCaseResult {
  readonly id: string;
  readonly category: ClassifierEvalCategory;
  readonly source: "hand-written" | "pi-session";
  /**
   * Who wrote the acceptable outcomes: `pi-fill` labels are Pi's saved fills taken unreviewed by
   * extraction (not a measure of agreement between the classifier and Pi); `none` for an unlabelled case.
   */
  readonly label: "hand-written" | "pi-fill" | "human" | "none";
  /** Pi-session cases: the basis notes, the turn's notes and its other source mutations. */
  readonly provenance?: {
    readonly notes: readonly string[];
    readonly otherMutations: readonly string[];
  };
  readonly route: ClassifierEvalCase["route"];
  readonly mode: ClassifierEvalCase["mode"];
  readonly status: ClassifierEvalCaseStatus;
  /** Present exactly for a miss. */
  readonly class?: ClassifierEvalMissClass;
  /** The index of the acceptable outcome a pass matched. */
  readonly matched?: number;
  /** Why it missed, was skipped or errored. */
  readonly detail?: string;
  readonly observed?: ClassifierEvalObserved;
  /** Classifier requests the turn made. */
  readonly requests: readonly { readonly purpose: string; readonly questions: number }[];
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number };
  /** The controller's bounded trace (questions, probabilities, used and ignored answers). */
  readonly trace?: ClassifierTurnOutcome["trace"];
}

type Counts = { cases: number; pass: number; miss: number; skipped: number; error: number };

export interface ClassifierEvalReport {
  readonly format: typeof CLASSIFIER_EVAL_REPORT_FORMAT;
  readonly run: {
    readonly mode: "scripted" | "live";
    readonly model: string;
    readonly corpus: { readonly format: string; readonly sha256: string; readonly cases: number };
    readonly spellCheck: boolean;
  };
  readonly totals: Counts & {
    readonly classes: Readonly<Record<ClassifierEvalMissClass, number>>;
    readonly categories: Readonly<Record<ClassifierEvalCategory, Counts>>;
  };
  readonly cases: readonly ClassifierEvalCaseResult[];
}

/** The classifier client for one case, or undefined to skip it (no script for the case). */
export type ClassifierEvalClientFor = (
  row: ClassifierEvalCase,
) => { readonly client: ClassifierClient; readonly errors?: readonly string[] } | undefined;

export interface ClassifierEvalReplayOptions {
  readonly mode: "scripted" | "live";
  readonly clientFor: ClassifierEvalClientFor;
  /** The model the requests name, recorded in the report; defaults to TypeSafe's, which scripts imitate. */
  readonly model?: string;
  /** Run the spell-check add-on first (off by default: it adds a classifier request when it is unsure). */
  readonly spellCheck?: boolean;
  /** Per-case bound; a live request that hangs ends the case as an error. */
  readonly caseTimeoutMs?: number;
  /** Only these case ids. */
  readonly only?: readonly string[];
  readonly onCase?: (result: ClassifierEvalCaseResult) => void;
}

/** Oldest entries dropped to the controller's conversation budget, as the host projects it. */
function conversationOf(row: ClassifierEvalCase): {
  entries: ClassifierConversationEntry[];
  omitted: number;
} {
  const entries: ClassifierConversationEntry[] = row.conversation.map((entry) => ({ ...entry }));
  const sizes = entries.map((entry) => new TextEncoder().encode(JSON.stringify(entry)).length);
  let total = sizes.reduce((sum, size) => sum + size, 0);
  let omitted = 0;
  while (omitted < entries.length && total > CLASSIFIER_CONVERSATION_BUDGET_BYTES) {
    total -= sizes[omitted]!;
    omitted += 1;
  }
  return { entries: entries.slice(omitted), omitted };
}

async function replayCase(
  corpus: ClassifierEvalCorpus,
  row: ClassifierEvalCase,
  options: ClassifierEvalReplayOptions,
): Promise<ClassifierEvalCaseResult> {
  const basisNotes = corpus.bases[row.basis]!.provenance?.notes ?? [];
  const base = {
    id: row.id,
    category: row.category,
    source: row.source.kind,
    route: row.route,
    mode: row.mode,
    label:
      row.source.kind === "hand-written"
        ? ("hand-written" as const)
        : (row.source.label ?? ("none" as const)),
    ...(row.source.kind === "pi-session"
      ? {
          provenance: {
            notes: [
              ...basisNotes,
              ...row.source.notes,
              ...(row.source.unlabelled === undefined
                ? []
                : [`unlabelled: ${row.source.unlabelled}`]),
            ],
            otherMutations: row.source.otherMutations,
          },
        }
      : {}),
  };
  const requests: { purpose: string; questions: number }[] = [];
  const usage = { inputTokens: 0, outputTokens: 0 };
  const result = (
    status: ClassifierEvalCaseStatus,
    rest: Partial<ClassifierEvalCaseResult> = {},
  ): ClassifierEvalCaseResult => ({ ...base, status, ...rest, requests, usage });
  if (row.acceptable.length === 0)
    return result("skipped", { detail: "unlabelled: no acceptable outcome" });
  const basis = corpus.bases[row.basis]!;
  if (basis.app === null)
    return result("skipped", {
      detail: "basis-unavailable: the accepted project source was not recovered",
    });
  const classifier = options.clientFor(row);
  if (classifier === undefined)
    return result("skipped", { detail: "no scripted answers for this case" });

  let fixture: ClassifierEvalFixture;
  try {
    fixture = await createClassifierEvalFixture(basis);
  } catch (error) {
    return result("error", {
      detail: `basis rebuild failed: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
  // The controller's own catalog session: a read-only snapshot of the basis the turn observed, so
  // the offered candidates are rebuilt from exactly what the turn read, even after it saved. The
  // replay reads it after the turn ends, so the turn does not close it.
  let opened: ClassifierCatalogPort | undefined;
  const open = programClassifierCatalog(() => fixture.service);
  const catalog: ClassifierCatalogOpener = async (input) => {
    const port = await open(input);
    if ("refused" in port) return port;
    const { close: _closedWithTheFixture, ...kept } = port;
    opened = kept;
    return kept;
  };
  let latest: string | undefined;
  const client: ClassifierClient = {
    configuration: classifier.client.configuration,
    async ask(request: ClassifierRequest) {
      const state = request.state as { latest_message?: unknown } | null;
      if (typeof state?.latest_message === "string") latest = state.latest_message;
      const answered = await classifier.client.ask(request);
      requests.push({ purpose: request.purpose, questions: Object.keys(request.questions).length });
      if (answered.usage !== undefined) {
        usage.inputTokens += answered.usage.inputTokens;
        usage.outputTokens += answered.usage.outputTokens;
      }
      return answered;
    },
  };
  const controller = createClassifierController({
    catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
    client,
    host: () => classifierHost(fixture.host),
    catalog,
    spellCheck: async () => options.spellCheck === true,
  });
  const signal = AbortSignal.timeout(options.caseTimeoutMs ?? 300_000);
  let outcome: ClassifierTurnOutcome | undefined;
  let observed: ClassifierEvalObserved;
  try {
    outcome = await controller.run({
      mode: row.mode,
      route: row.route,
      target: fixture.target,
      sessionId: SESSION,
      message: row.request,
      conversation: conversationOf(row),
      pending: null,
      signal,
      ...(row.mode === "generation"
        ? {
            generation: {
              kind: "generate",
              origin: "application",
              instructions: row.request,
              runLine: PROGRAM_GENERATION_CANNOT_ASK,
            },
          }
        : {}),
    });
    observed = observeOutcome(outcome, fixture.mutations);
  } catch (error) {
    if (signal.aborted)
      return result("error", {
        detail: `the case exceeded ${options.caseTimeoutMs ?? 300_000} ms`,
      });
    observed = {
      kind: "fault",
      summary: `the controller threw: ${error instanceof Error ? error.message : String(error)}`,
      code: null,
      reason: "threw",
    };
  }
  const trace = outcome === undefined ? undefined : { trace: outcome.trace };
  if ((classifier.errors?.length ?? 0) > 0)
    return result("error", {
      detail: `scripted answers: ${classifier.errors!.join("; ")}`,
      observed,
      ...trace,
    });
  const spans = buildClassifierSpanPool(latest ?? row.request);
  const pool =
    opened === undefined
      ? undefined
      : await buildClassifierConstructionPool(opened, client.configuration.maxChoiceOptions);
  const verdict = await classify(row.acceptable, observed, (target) =>
    pool === undefined || "refused" in pool
      ? { reachable: false, gap: "catalog", detail: "the catalog was not available at this basis" }
      : offeredFor(target, pool, spans),
  );
  switch (verdict.status) {
    case "pass":
      return result("pass", { matched: verdict.matched, observed, ...trace });
    case "miss":
      return result("miss", { class: verdict.class, detail: verdict.detail, observed, ...trace });
    case "error":
      return result("error", { detail: verdict.detail, observed, ...trace });
  }
}

function counts(): Counts {
  return { cases: 0, pass: 0, miss: 0, skipped: 0, error: 0 };
}

/** Replays the corpus in order and returns the classified report. */
export async function replayClassifierEvalCorpus(
  corpus: ClassifierEvalCorpus,
  options: ClassifierEvalReplayOptions,
): Promise<ClassifierEvalReport> {
  const rows =
    options.only === undefined
      ? corpus.cases
      : corpus.cases.filter((row) => options.only!.includes(row.id));
  const cases: ClassifierEvalCaseResult[] = [];
  for (const row of rows) {
    const result = await replayCase(corpus, row, options);
    cases.push(result);
    options.onCase?.(result);
  }
  const totals = {
    ...counts(),
    classes: Object.fromEntries(CLASSIFIER_EVAL_MISS_CLASSES.map((name) => [name, 0])) as Record<
      ClassifierEvalMissClass,
      number
    >,
    categories: Object.fromEntries(
      CLASSIFIER_EVAL_CATEGORIES.map((name) => [name, counts()]),
    ) as Record<ClassifierEvalCategory, Counts>,
  };
  for (const row of cases) {
    totals.cases += 1;
    totals[row.status] += 1;
    totals.categories[row.category].cases += 1;
    totals.categories[row.category][row.status] += 1;
    if (row.class !== undefined) totals.classes[row.class] += 1;
  }
  const model = options.model ?? defaultClassifierModel(DEFAULT_CLASSIFIER_PROVIDER).model;
  return {
    format: CLASSIFIER_EVAL_REPORT_FORMAT,
    run: {
      mode: options.mode,
      model,
      corpus: {
        format: corpus.format,
        sha256: createHash("sha256").update(JSON.stringify(corpus)).digest("hex"),
        cases: rows.length,
      },
      spellCheck: options.spellCheck === true,
    },
    totals,
    cases,
  };
}

const marked = (row: ClassifierEvalCaseResult): boolean =>
  row.provenance !== undefined &&
  (row.provenance.notes.length > 0 || row.provenance.otherMutations.length > 0);
const cell = (text: string): string =>
  text.replace(/\|/gu, "\\|").replace(/\s+/gu, " ").slice(0, 160);

/** A short text summary for the human evaluator: totals, misses by class and one line per case. */
export function summarizeClassifierEvalReport(report: ClassifierEvalReport): string {
  const { totals } = report;
  const lines = [
    "# classifier evaluation replay",
    "",
    `Mode: ${report.run.mode} · model ${report.run.model} · spell check ${report.run.spellCheck ? "on" : "off"} · corpus ${report.run.corpus.sha256.slice(0, 12)} (${report.run.corpus.cases} cases)`,
    "",
    `Pass ${totals.pass} · miss ${totals.miss} · skipped ${totals.skipped} · error ${totals.error}`,
    "",
    "| Miss class | Cases |",
    "|---|---|",
    ...CLASSIFIER_EVAL_MISS_CLASSES.map((name) => `| ${name} | ${totals.classes[name]} |`),
    "",
    "| Category | Cases | Pass | Miss | Skipped | Error |",
    "|---|---|---|---|---|---|",
    ...CLASSIFIER_EVAL_CATEGORIES.filter((name) => totals.categories[name].cases > 0).map(
      (name) => {
        const row = totals.categories[name];
        return `| ${name} | ${row.cases} | ${row.pass} | ${row.miss} | ${row.skipped} | ${row.error} |`;
      },
    ),
    "",
    "| Case | Category | Label | Status | Class | Detail |",
    "|---|---|---|---|---|---|",
    ...report.cases.map(
      (row) =>
        `| ${cell(row.id)}${marked(row) ? " *" : ""} | ${row.category} | ${row.label} | ${row.status} | ${row.class ?? ""} | ${cell(row.detail ?? row.observed?.summary ?? "")} |`,
    ),
    ...(report.cases.some(marked)
      ? [
          "",
          "\\* Pi-session case with provenance notes or other source mutations in its turn; see `provenance` in the JSON report.",
        ]
      : []),
    ...(report.cases.some((row) => row.label === "pi-fill")
      ? [
          "",
          "Labels marked `pi-fill` are Pi's saved fills taken unreviewed by extraction; they are not a measure of agreement between the classifier and Pi.",
        ]
      : []),
    "",
  ];
  return lines.join("\n");
}
