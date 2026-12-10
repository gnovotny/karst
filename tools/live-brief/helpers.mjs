/**
 * Pure helpers of the live brief harness. `selectBrief`, `containsText`, `summarizeTurns`,
 * `followUpFailure` and the link check adapt emdash-build `scripts/smoke-turns.mjs`
 * (MIT, Cloudflare; see UPSTREAM.json and UPSTREAM-LICENSE).
 */

const LOCAL_ORIGIN = "http://live-brief.local";

/** Pick a brief by id (default: the first). A trial's inputs are frozen, so nothing overrides it. */
export function selectBrief(briefs, id = Object.keys(briefs)[0]) {
  const brief = Object.hasOwn(briefs, id) ? briefs[id] : undefined;
  if (brief === undefined) {
    throw new Error(`Unknown brief "${id}". Choose one of: ${Object.keys(briefs).join(", ")}.`);
  }
  return { id, ...brief };
}

/** The first message of a trial. A first version answers no question, so the answer goes up front. */
export function buildMessage(brief) {
  return `${brief.prompt}\n\n${brief.answer}`;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** Whether `content` contains `text` as whole words or numbers, ignoring case unless `matchCase`. */
export function containsText(content, text, matchCase = false) {
  return new RegExp(`(?<![\\w.])${escapeRegExp(text)}(?![\\w])`, matchCase ? "" : "i").test(
    content,
  );
}

const collapsed = (text) => text.replace(/\s+/gu, " ").trim();

/**
 * The ways to read a `<main>`. `innerText` keeps `£5<span>.20</span>` whole, and is what a reader
 * sees. It also reads `<span>Join</span><span>now</span>` as "Joinnow", because Solid output keeps
 * no whitespace between inline elements, so its text nodes are read a second way, space-joined.
 */
export function textReadings(main) {
  return [collapsed(main.innerText), collapsed(main.segments.join(" "))];
}

/**
 * Whether a reading of `main` contains `text`. With `matchCase`, a reading must keep its case: the
 * segments reading does, since `innerText` applies CSS `text-transform` and its text nodes do not.
 */
export function mainContains(main, text, matchCase = false) {
  return textReadings(main).some((reading) => containsText(reading, text, matchCase));
}

/** Whether an anchor in `hrefs` points at `path`; a query is compared only when `path` has one. */
export function hasLinkToPath(hrefs, path) {
  const wanted = new URL(path, LOCAL_ORIGIN);
  return hrefs.some((href) => {
    try {
      const url = new URL(href, LOCAL_ORIGIN);
      return (
        url.origin === LOCAL_ORIGIN &&
        url.pathname === wanted.pathname &&
        (wanted.search === "" || url.search === wanted.search)
      );
    } catch {
      return false;
    }
  });
}

/** `/a?b=c`, the key a page is crawled under. */
export function canonicalPath(path) {
  const url = new URL(path, LOCAL_ORIGIN);
  return `${url.pathname}${url.search}`;
}

export function describeAssertion({ path, contains, link, absent }) {
  const what = [
    ...(contains === undefined ? [] : [`text "${contains}"`]),
    ...(link === undefined ? [] : [`a link to ${link}`]),
  ].join(" and ");
  return `${path} must ${absent === true ? "not have" : "have"} ${what} in main`;
}

/**
 * One `{path, contains?, link?, absent?}` against a page read as `{status, main}`. `absent: true`
 * inverts the check. `passed` is null when the page has no main to read: nothing is proved. A page
 * answered 4xx or 5xx, or showing Karst's not-found page with no main, fails it.
 */
export function evaluateAssertion(assertion, page) {
  if (page === undefined || page.main === null) {
    const missing = (page?.status ?? 0) >= 400 || page?.notFound === true;
    return { ...assertion, passed: missing ? false : null };
  }
  const found =
    (assertion.contains === undefined || mainContains(page.main, assertion.contains)) &&
    (assertion.link === undefined || hasLinkToPath(page.main.hrefs, assertion.link));
  return { ...assertion, passed: assertion.absent === true ? !found : found };
}

const BRIEF_KEYS = new Set([
  "prompt",
  "answer",
  "followUps",
  "buildAssertions",
  "records",
  "seeds",
  "accounts",
]);
const STEP_KEYS = new Set(["prompt", "expect", "assertions", "confirmData", "mapMisfits"]);
const ASSERTION_KEYS = new Set(["path", "contains", "link", "absent"]);
const isText = (value) => typeof value === "string" && value.trim() !== "";

function assertionProblems(where, assertions = []) {
  return assertions
    .filter(
      (assertion) =>
        Object.keys(assertion).some((name) => !ASSERTION_KEYS.has(name)) ||
        typeof assertion.path !== "string" ||
        !assertion.path.startsWith("/") ||
        (assertion.contains === undefined && assertion.link === undefined) ||
        (assertion.absent !== undefined && typeof assertion.absent !== "boolean"),
    )
    .map((assertion) => `${where} has an invalid assertion: ${JSON.stringify(assertion)}`);
}

/** One follow-up step's problems; `where` names it, as `todo.followUps[0]`. */
function stepProblems(where, step) {
  if (step === null || typeof step !== "object" || Array.isArray(step)) {
    return [`${where} must be an object`];
  }
  const problems = Object.keys(step)
    .filter((key) => !STEP_KEYS.has(key))
    .map((key) => `${where} has unknown key ${JSON.stringify(key)}`);
  for (const key of ["prompt", "expect"]) {
    if (!isText(step[key])) problems.push(`${where}.${key} must be text`);
  }
  // The audit matches it with its case, so it must be the label the step's prompt asks for.
  if (isText(step.expect) && !containsText(String(step.prompt), step.expect, true)) {
    problems.push(`${where}.expect must be text its prompt states, with its case`);
  }
  if (step.confirmData !== undefined && typeof step.confirmData !== "boolean") {
    problems.push(`${where}.confirmData must be true or false`);
  }
  if (step.mapMisfits !== undefined) {
    const map = step.mapMisfits;
    if (
      map === null ||
      typeof map !== "object" ||
      Array.isArray(map) ||
      Object.keys(map).length === 0 ||
      !Object.entries(map).every(([from, to]) => isText(from) && isText(to))
    ) {
      problems.push(`${where}.mapMisfits must map old enum values to new ones, as text`);
    } else if (step.confirmData !== true) {
      problems.push(`${where}.mapMisfits needs confirmData: true`);
    }
  }
  return [...problems, ...assertionProblems(`${where}.assertions`, step.assertions)];
}

/**
 * Every problem of `briefs.json`, as text. A brief is `{prompt, answer, followUps, buildAssertions?,
 * records?, seeds?, accounts?}`; `followUps` lists one or more steps `{prompt, expect, assertions?,
 * confirmData?, mapMisfits?}`, sent in order in the trial's conversation. `accounts: true` starts
 * the trial's project with auth enabled. Any other key is refused.
 */
export function validateBriefs(briefs) {
  const problems = [];
  for (const [id, brief] of Object.entries(briefs)) {
    for (const key of Object.keys(brief)) {
      if (!BRIEF_KEYS.has(key)) problems.push(`${id} has unknown key ${JSON.stringify(key)}`);
    }
    for (const key of ["prompt", "answer"]) {
      if (!isText(brief[key])) problems.push(`${id}.${key} must be text`);
    }
    if (!Array.isArray(brief.followUps) || brief.followUps.length === 0) {
      problems.push(`${id}.followUps must list at least one step`);
    } else {
      brief.followUps.forEach((step, index) => {
        problems.push(...stepProblems(`${id}.followUps[${String(index)}]`, step));
      });
    }
    for (const key of ["records", "accounts"]) {
      if (brief[key] !== undefined && typeof brief[key] !== "boolean") {
        problems.push(`${id}.${key} must be true or false`);
      }
    }
    if (
      brief.seeds !== undefined &&
      (!Array.isArray(brief.seeds) ||
        brief.seeds.length === 0 ||
        brief.seeds.some(
          (seed) =>
            typeof seed !== "string" ||
            !containsText(`${String(brief.prompt)}\n${String(brief.answer)}`, seed),
        ))
    ) {
      problems.push(`${id}.seeds must be values the prompt or answer states`);
    }
    problems.push(...assertionProblems(`${id}.buildAssertions`, brief.buildAssertions));
  }
  return problems;
}

function emptyTokens() {
  return { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
}

function addTokens(total, tokens) {
  for (const key of Object.keys(total)) total[key] += tokens?.[key] ?? 0;
}

/** Totals across the trial's turn records (`createTurn`). */
export function summarizeTurns(records) {
  const summary = {
    turns: records.length,
    byOutcome: {},
    wallMs: 0,
    steps: 0,
    tokens: emptyTokens(),
    costTotal: 0,
    toolCalls: 0,
    toolFailures: 0,
    toolMs: 0,
  };
  for (const record of records) {
    summary.byOutcome[record.outcome] = (summary.byOutcome[record.outcome] ?? 0) + 1;
    summary.wallMs += record.wallMs;
    summary.steps += record.steps;
    addTokens(summary.tokens, record.tokens);
    summary.costTotal += record.costTotal ?? 0;
    for (const tool of Object.values(record.tools ?? {})) {
      summary.toolCalls += tool.calls;
      summary.toolFailures += tool.failures;
      summary.toolMs += tool.ms;
    }
  }
  return summary;
}

export function createTurn(kind, startedAt) {
  return {
    kind,
    startedAt,
    outcome: "running",
    wallMs: 0,
    steps: 0,
    tokens: emptyTokens(),
    costTotal: 0,
    tools: {},
    lastStopReason: null,
    error: null,
    /** Helm's `continuation` decision after this turn settled: `none`, `starting` or `not-seen`. */
    decision: null,
  };
}

/**
 * The turn whose ending decides a step (a sent turn, the continuations after it and the runs no turn
 * waited for): a run no turn waited for, whose work the audit cannot place (`untracked-turn`); else
 * the first turn that ended neither `finished` nor not started (`overtaken`, `not-started`); else
 * one whose decision was not seen; else the sent turn. A continuation that did not start leaves the
 * step to the audit. A turn a `stopped-call` continuation follows (an argument guard stopped one of
 * its calls and Helm continued it) is passed over: that continuation decides in its place.
 */
export function stepTurn({ turn, continuations = [], untracked = [] }) {
  if (untracked.length > 0) return { ...untracked[0], outcome: "untracked-turn" };
  const turns = [turn, ...continuations].filter(
    (_, at, all) => all[at + 1]?.details?.kind !== "stopped-call",
  );
  for (const next of turns) {
    if (!["finished", "overtaken", "not-started"].includes(next.outcome)) return next;
    if (next.decision === "not-seen") return { ...next, outcome: "decision-not-seen" };
  }
  return turns[0];
}

/**
 * One `frames.ndjson` line: the frame as it arrived plus `atMs`, the time the harness received it
 * (epoch milliseconds), so a transcript gives the time between two frames as well as their order.
 */
export function frameLine(frame, atMs) {
  return `${JSON.stringify({ ...frame, atMs })}\n`;
}

/** One conversation frame's effect on the running turn. `open` holds tool starts by call id. */
export function applyFrameToTurn(turn, frame, nowMs, open) {
  if (frame.kind !== "event") return;
  const event = frame.event;
  if (event.type === "message_end" && event.message?.role === "assistant") {
    turn.steps += 1;
    addTokens(turn.tokens, event.message.usage);
    turn.costTotal += event.message.usage?.cost?.total ?? 0;
    turn.lastStopReason = event.message.stopReason ?? null;
    turn.error = event.message.errorMessage ?? null;
  } else if (event.type === "tool_execution_start") {
    const tool = (turn.tools[event.toolName] ??= { calls: 0, failures: 0, ms: 0 });
    tool.calls += 1;
    open.set(event.toolCallId, nowMs);
  } else if (event.type === "tool_execution_end") {
    const tool = (turn.tools[event.toolName] ??= { calls: 0, failures: 0, ms: 0 });
    if (event.isError) tool.failures += 1;
    const started = open.get(event.toolCallId);
    if (started !== undefined) {
      tool.ms += nowMs - started;
      open.delete(event.toolCallId);
    }
  }
}

const SOURCE_EDIT_TOOLS = new Set(["apply_patch", "source_edit"]);
const MUTATION_TOOLS = new Set([
  ...SOURCE_EDIT_TOOLS,
  "application_write",
  "accept_draft",
  "discard_draft",
  "save_program",
  "restore_program",
  "set_program_profile",
  "set_program_attachment",
  "attach_program",
  "restore_revision",
  "reprint",
  "cleanup_database",
  "data_create",
  "data_remove",
  "data_update",
  "dependency_add",
  "dependency_remove",
  "dependency_update",
]);
const CATALOG_ENTRY = /^(?:instance\.|assembly\.|recipe\.)/u;
const TEMPLATE_READ = /^(?:template_|assembly_)/u;

/**
 * `ask_questions` counts: `asked` and `answered` count calls; `recommended`, `firstOption` (no
 * option recommended) and `freeText` (no options: the brief's `answer`) count the questions of the
 * answered calls by the answer each got.
 */
export function emptyQuestions() {
  return { asked: 0, answered: 0, recommended: 0, firstOption: 0, freeText: 0 };
}

/** `after` minus `before`, key by key (`emptyQuestions`'s keys). */
export function questionsBetween(before, after) {
  return Object.fromEntries(Object.keys(after).map((key) => [key, after[key] - before[key]]));
}

export function createCounters() {
  return {
    toolCalls: 0,
    tools: {},
    templateReads: 0,
    catalogOperations: 0,
    sourceEdits: 0,
    applicationEdits: 0,
    mutationAttempts: 0,
    refusedMutations: 0,
    draftedMutations: 0,
    confirmationsRequired: 0,
    uncertainMutations: 0,
    questionsCancelled: 0,
    /** `ask_questions` calls asked and answered, and how their questions were answered (driver.mjs). */
    questions: emptyQuestions(),
    /** Held row changes confirmed in a step whose brief has `confirmData` (driver.mjs). */
    dataConfirmations: 0,
    /** Misfits answered in such a step as its `mapMisfits` names them, each `{misfit, to}`: its id and the value it maps to. */
    misfitChoices: [],
    diagnostics: {},
    /** Pages the agent's `app_observe` and `app_act` results showed, `{route, text}`. */
    observations: [],
  };
}

function countDiagnostics(counters, value) {
  // Once per code per value: a result repeats its codes in its text and its structured details.
  const text = JSON.stringify(value ?? null);
  for (const code of new Set(text.match(/KST_[A-Z0-9_]+/gu) ?? [])) {
    counters.diagnostics[code] = (counters.diagnostics[code] ?? 0) + 1;
  }
}

/** A tool result's structured value (the first text block as JSON, else its details) and its prose text. */
function resultValue(result) {
  const text = result?.content?.find?.((block) => block?.type === "text")?.text;
  let value = result?.details;
  if (typeof text === "string") {
    try {
      value = JSON.parse(text);
    } catch {
      // Prose: the details, if any, say.
    }
  }
  return { value, text };
}

/** A tool result's `status` or `outcome`; the first text block is the result as JSON. */
export function toolResultStatus(result) {
  const { value } = resultValue(result);
  return value?.status ?? value?.outcome;
}

/** Every `code` or `cause` field of a structured value that names a diagnostic (`KST_...`). */
function structuredCodes(value, codes = new Set()) {
  if (Array.isArray(value)) {
    for (const item of value) structuredCodes(item, codes);
  } else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (
        (key === "code" || key === "cause") &&
        typeof item === "string" &&
        /^KST_[A-Z0-9_]+$/u.test(item)
      ) {
        codes.add(item);
      } else structuredCodes(item, codes);
    }
  }
  return codes;
}

/**
 * A tool result's diagnostics: the codes of its structured diagnostics or refusal, or, for a tool
 * that threw, the codes in its message. Prose names codes without raising them and counts nothing.
 */
function countResultDiagnostics(counters, event) {
  const { value, text } = resultValue(event.result);
  // `explain_diagnostic`'s served value is the registry's own text about a code, not a raised one.
  const raised =
    event.toolName === "explain_diagnostic" && value?.outcome === "served" ? null : value;
  const codes = event.isError
    ? new Set(JSON.stringify(text ?? value ?? null).match(/KST_[A-Z0-9_]+/gu) ?? [])
    : structuredCodes(raised);
  for (const code of codes) counters.diagnostics[code] = (counters.diagnostics[code] ?? 0) + 1;
}

/** One conversation frame's effect on the trial's counters. */
export function countFrame(counters, frame) {
  if (frame.kind === "action") {
    if (frame.action.type === "notice") countDiagnostics(counters, frame.action.notice);
    if (frame.action.type === "ended") countDiagnostics(counters, frame.action.diagnostic);
    return;
  }
  if (frame.kind !== "event") return;
  const event = frame.event;
  if (event.type === "tool_execution_start") {
    counters.toolCalls += 1;
    counters.tools[event.toolName] = (counters.tools[event.toolName] ?? 0) + 1;
    if (TEMPLATE_READ.test(event.toolName)) counters.templateReads += 1;
    if (MUTATION_TOOLS.has(event.toolName)) counters.mutationAttempts += 1;
    if (SOURCE_EDIT_TOOLS.has(event.toolName)) counters.sourceEdits += 1;
    if (event.toolName === "application_write") {
      const operations = Array.isArray(event.args?.operations) ? event.args.operations : [{}];
      for (const operation of operations) {
        if (CATALOG_ENTRY.test(String(operation?.kind))) counters.catalogOperations += 1;
        else counters.applicationEdits += 1;
      }
    }
  } else if (event.type === "tool_execution_end") {
    countResultDiagnostics(counters, event);
    if (event.toolName === "app_observe" || event.toolName === "app_act") {
      const page = resultValue(event.result).value?.page;
      if (typeof page?.route === "string" && Array.isArray(page.text)) {
        counters.observations.push({ route: page.route, text: page.text.join("\n") });
      }
    }
    if (!MUTATION_TOOLS.has(event.toolName)) return;
    const status = toolResultStatus(event.result);
    if (event.isError || status === "refused") counters.refusedMutations += 1;
    else if (status === "drafted") counters.draftedMutations += 1;
    else if (status === "confirmation-required") counters.confirmationsRequired += 1;
    else if (status === "uncertain") counters.uncertainMutations += 1;
  }
}

/** The paths of a round's `expectFoundOn` or `expectCaselessOn` (`key`) that hold `label`. */
const labelPaths = (round, key, label) => round[key]?.[label] ?? [];

/**
 * Whether a step's expected text reached a page: `undefined` no expected text; `null` it proves
 * nothing, either way; `false` it did not land, on a complete crawl of readable pages. `before` is
 * the round audited before the step (the build's, or the previous step's), `after` the step's own;
 * each round holds every step's label (`summarizeRound`).
 */
export function landedState(expected, before, after) {
  if (expected === undefined || expected === "") return undefined;
  if (labelPaths(before, "expectFoundOn", expected).length > 0) return null;
  if (labelPaths(after, "expectFoundOn", expected).length > 0) return true;
  if (after.truncation !== null || after.unreadablePaths.length > 0) return null;
  // Only in another case ("Insurance Value"): the edit may have landed, or the build's text stayed.
  if (labelPaths(after, "expectCaselessOn", expected).length > 0) return null;
  return false;
}

/** A failed round's reason, naming its first issue's path and reason ("/ not-found"). */
function auditFailure(round, name) {
  const issue = round.issues?.[0];
  const what = issue === undefined ? "" : `: ${issue.path} ${issue.reason}`;
  return `The site audit failed after ${name}${what}.`;
}

/**
 * Why a follow-up step's round failed, or `undefined`. `landed === false` means the edit's text
 * never reached a page; `null` and `undefined` prove nothing (`trialVerdict` reports them as
 * inconclusive). `name` names the step in the reason (`stepNames`).
 */
export function followUpFailure({
  round,
  landed,
  expected,
  assertions = [],
  name = "the follow-up",
  observedOn = [],
}) {
  if (!round.success) return auditFailure(round, name);
  const failed = assertions.find((assertion) => assertion.passed === false);
  if (failed !== undefined) return `After ${name}, ${describeAssertion(failed)}.`;
  if (landed === false) {
    const bare = (path) => path.replace(/[?#].*$/u, "");
    const reached = new Set(
      [...(round.checkedPaths ?? []), ...Object.keys(round.pages ?? {})].map(bare),
    );
    const unreached = observedOn.find((path) => !reached.has(path));
    // A truncated crawl may simply have stopped before the page.
    const why = round.truncation === null ? "is unreachable from /" : "the crawl did not reach";
    const seen =
      unreached === undefined
        ? ""
        : ` The agent's own observation showed it on ${unreached}, which ${why}.`;
    return `No page's main contains "${expected}" after ${name}.${seen}`;
  }
  return undefined;
}

/** The paths (no query or hash) the agent's observations showed `expected` on, first seen first. */
export function observedPaths(observations, expected) {
  if (expected === undefined || expected === "") return [];
  const paths = observations
    .filter((observation) => observation.text.includes(expected))
    .map((observation) => observation.route.replace(/[?#].*$/u, ""));
  return [...new Set(paths)];
}

/**
 * How reasons name a brief's step `index`: `label` in "the follow-up 2 turn", `name` in "after
 * follow-up 2" and `Name` at a sentence's start. A brief of one step says "the follow-up".
 */
export function stepNames(brief, index) {
  if (brief.followUps.length === 1) {
    return { label: "follow-up", name: "the follow-up", Name: "The follow-up" };
  }
  const label = `follow-up ${String(index + 1)}`;
  return { label, name: label, Name: `Follow-up ${String(index + 1)}` };
}

/** Turn endings that say nothing about the product's or the model's authoring. */
const INFRASTRUCTURE_OUTCOMES = new Set([
  "error",
  "session-ended",
  "stream-lost",
  "send-refused",
  "send-queued",
  "decision-not-seen",
  "untracked-turn",
]);

function turnVerdict(turn, label) {
  if (turn.outcome === "finished") return undefined;
  if (turn.outcome === "untracked-turn") {
    return {
      status: "inconclusive",
      reason: `Pi ran a turn in the ${label} step that no sent message or continuation accounts for.`,
    };
  }
  const which = turn.kind === "continuation" ? `${label} step's continuation` : label;
  const reason = `The ${which} turn ended as ${turn.outcome}${turn.error ? `: ${turn.error}` : ""}.`;
  return { status: INFRASTRUCTURE_OUTCOMES.has(turn.outcome) ? "inconclusive" : "failed", reason };
}

function assertionsVerdict(assertions, name) {
  const failed = assertions.find((assertion) => assertion.passed === false);
  if (failed !== undefined) {
    return { status: "failed", reason: `After ${name}, ${describeAssertion(failed)}.` };
  }
  const unproved = assertions.find((assertion) => assertion.passed === null);
  if (unproved !== undefined) {
    return {
      status: "inconclusive",
      reason: `After ${name}, could not read main for: ${describeAssertion(unproved)}.`,
    };
  }
  return undefined;
}

/**
 * A run's trials counted by status. `invalid` (a failed arm check) and `not-run` (the load gate
 * gave up first) are counted apart from the verdicts `ok`, `failed` and `inconclusive`: neither
 * says anything about the arm.
 */
export function countStatuses(trials) {
  const counts = { ok: 0, failed: 0, inconclusive: 0, invalid: 0, "not-run": 0 };
  for (const { status } of trials) counts[status] = (counts[status] ?? 0) + 1;
  return counts;
}

/** Why the build alone settles the trial, or `undefined` when a follow-up can still prove it. */
export function buildVerdict(build) {
  const { round, servedLatest } = build;
  return (
    turnVerdict(stepTurn(build), "build") ??
    (round.success ? undefined : { status: "failed", reason: auditFailure(round, "the build") }) ??
    assertionsVerdict(round.assertions, "the build") ??
    (servedLatest
      ? undefined
      : { status: "inconclusive", reason: "The latest revision was not served after the build." })
  );
}

/**
 * Why the brief's `seeds` keep an otherwise `ok` trial from `ok`, or `undefined`. `seedRows` is
 * whether every seed is a string value of an app row in the project's database (metrics.mjs
 * `readSeedRows`): `false` fails, since the page's text then comes from somewhere other than the
 * records, such as a list in the source; `null` (the database not read) is inconclusive.
 */
export function seedRowsVerdict(seeds, seedRows) {
  if (seeds === undefined || seedRows === true) return undefined;
  const listed = seeds.map((seed) => `"${seed}"`).join(", ");
  return seedRows === false
    ? { status: "failed", reason: `The database's app rows do not hold every seed: ${listed}.` }
    : { status: "inconclusive", reason: `The database was not read for the seeds ${listed}.` };
}

/**
 * One follow-up step's verdict, seeds aside: `ok` needs positive proof that it landed, so a result
 * that proves nothing is never `ok`. `step` is its record (`{turn, continuations?, untracked?,
 * round, servedLatest, revisions, dataConfirmations}`), `expected` its label and `before` the round
 * audited before it. `step.revisions` counts the revisions the gate accepted during the step: 0
 * fails it whatever the pages show, since a page can show text no revision holds (run
 * `20261126T111918968Z-803944`), unless the step confirmed a held data change
 * (`dataConfirmations`, only a `confirmData` step confirms): a data-only change saves no revision;
 * 0 with `expected` already in `before` and no failed check of the round is inconclusive, since
 * the step had nothing to add;
 * `null` or absent is inconclusive. `names` (`stepNames`) name the step in the reason.
 * `{status, reason, landed}`.
 */
export function stepVerdict({ step, expected, before, names }) {
  const { label, name, Name } = names;
  const revisions = step.revisions ?? null;
  const landed = landedState(expected, before, step.round);
  const turnFailure = turnVerdict(stepTurn(step), label);
  if (turnFailure !== undefined) return { ...turnFailure, landed };
  if (revisions === 0 && (step.dataConfirmations ?? 0) === 0) {
    // The model may find the label already built and change nothing (run
    // `20261127T181832856Z-08d49a`, hand-written.plant-watering.1): no revision proves nothing.
    if (
      expected !== undefined &&
      labelPaths(before, "expectFoundOn", expected).length > 0 &&
      followUpFailure({
        round: step.round,
        landed,
        expected,
        assertions: step.round.assertions,
        name,
        observedOn: step.observedOn,
      }) === undefined
    ) {
      return {
        status: "inconclusive",
        reason: `${Name} saved no revision, and "${expected}" was already in main before it was sent.`,
        landed,
      };
    }
    return {
      status: "failed",
      reason: `${Name} saved no revision: the gate accepted none after it was sent.`,
      landed,
    };
  }
  const failure = followUpFailure({
    round: step.round,
    landed,
    expected,
    assertions: step.round.assertions,
    name,
    observedOn: step.observedOn,
  });
  if (failure !== undefined) return { status: "failed", reason: failure, landed };
  const unproved = assertionsVerdict(step.round.assertions, name);
  if (unproved !== undefined) return { ...unproved, landed };
  if (!step.servedLatest) {
    return {
      status: "inconclusive",
      reason: `The latest revision was not served after ${name}.`,
      landed,
    };
  }
  if (revisions === null) {
    return {
      status: "inconclusive",
      reason: `${Name}'s accepted revisions were not counted.`,
      landed,
    };
  }
  if (landed === null) {
    return {
      status: "inconclusive",
      reason: `"${expected}" was already in main before the edit, is there only in another case, or a page could not be read.`,
      landed,
    };
  }
  if (landed === undefined && step.round.assertions.length === 0) {
    return { status: "inconclusive", reason: `${Name} has nothing to check.`, landed };
  }
  return { status: "ok", reason: null, landed };
}

/**
 * The trial's status: `ok`, `failed` or `inconclusive`, why, and `landed`, each step's
 * `landedState` in order. The build must pass (`buildVerdict`), then every step of
 * `brief.followUps` in order (`stepVerdict`, each against the round before it): the first step
 * that is not `ok`, or did not run, decides. A brief with `seeds` also needs `seedRows` true
 * (`seedRowsVerdict`), read after the last step's round.
 */
export function trialVerdict({ brief, build, followUps = [], seedRows = null }) {
  const afterBuild = buildVerdict(build);
  if (afterBuild !== undefined) return { ...afterBuild, landed: [] };
  const landed = [];
  let before = build.round;
  for (const [index, { expect }] of brief.followUps.entries()) {
    const names = stepNames(brief, index);
    const step = followUps[index];
    if (step === undefined) {
      return { status: "inconclusive", reason: `${names.Name} did not run.`, landed };
    }
    const verdict = stepVerdict({ step, expected: expect, before, names });
    landed.push(verdict.landed);
    if (verdict.status !== "ok") return { status: verdict.status, reason: verdict.reason, landed };
    before = step.round;
  }
  const rows = seedRowsVerdict(brief.seeds, seedRows);
  if (rows !== undefined) return { ...rows, landed };
  return { status: "ok", reason: null, landed };
}
