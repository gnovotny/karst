/**
 * One trial's state machine (`building`, `auditing`, `following-up`, `done`, after emdash-build
 * `scripts/smoke-chat.mjs`; see UPSTREAM.json). Everything that touches the world is in `deps`, so
 * a test can run it against a fake conversation server.
 */
import { readActivityLog, readPrompts } from "../replay/finished-run.mjs";

import {
  buildMessage,
  buildVerdict,
  createCounters,
  emptyQuestions,
  questionsBetween,
  observedPaths,
  stepNames,
  stepVerdict,
  summarizeTurns,
  trialVerdict,
} from "./helpers.mjs";
import { armInstructionSet, instructionSetLabel } from "./manifest.mjs";

/** Whether `value` is the sorted selection `expected` lists, in any order. */
const sameSelection = (value, expected) =>
  Array.isArray(value) &&
  value.length === expected.length &&
  [...value].sort().every((id, index) => id === expected[index]);

const DEFAULT_SERVE_WAIT_MS = 120_000;
const DEFAULT_START_TIMEOUT_MS = 120_000;
/** The service logs a grant's `agent attached` line as Pi starts; the log may lag the reply. */
const DEFAULT_ATTACHED_WAIT_MS = 5_000;

/** A failed arm check: `check` names it; the trial ends `invalid`. */
class ArmCheckFailed extends Error {
  constructor(check, message) {
    super(message);
    this.check = check;
  }
}

/**
 * Why a system prompt does not prove `arm` ran, or `undefined`: it lacks the arm's `promptMarker`
 * (`prompt-marker`), or holds another arm's (`other-marker`). `{check, message}`.
 */
export function promptMarkerProblem(text, arm, arms) {
  if (arm.promptMarker !== undefined && !text.includes(arm.promptMarker)) {
    return { check: "prompt-marker", message: `lacks the arm's marker ${arm.promptMarker}` };
  }
  const other = arms.find(
    (item) =>
      item.id !== arm.id && item.promptMarker !== undefined && text.includes(item.promptMarker),
  );
  return other === undefined
    ? undefined
    : { check: "other-marker", message: `holds arm ${other.id}'s marker ${other.promptMarker}` };
}

/** The conversation's `agent attached` lines in the activity log, in log order. */
const attachedLines = (activity, conversationId) =>
  activity.filter(
    (line) =>
      line.message.startsWith("agent attached") && line.detail?.conversation === conversationId,
  );

/**
 * The arm check over a project's logs, as `{problem, digests}`: `problem` is `{check, message}`
 * or `undefined`, `digests` every prompt digest the lines name. Every `agent attached` line of the
 * conversation carries the arm's set (`attached-set`, also when there is none) and names a prompt
 * whose file exists (`prompt-file`), and that prompt passes `promptMarkerProblem`. `arms` are the
 * manifest's, whose markers the prompt must not hold.
 */
export function armLogProblem({
  project,
  conversationId,
  arm,
  arms,
  activity = readActivityLog(project),
}) {
  const expected = armInstructionSet(arm);
  const lines = attachedLines(activity, conversationId);
  const prompts = readPrompts(project, conversationId, activity);
  const digests = prompts.map(({ digest }) => digest);
  const found = (() => {
    if (lines.length === 0) {
      return { check: "attached-set", message: "no agent attached line names the conversation" };
    }
    const other = lines.find((line) => !sameSelection(line.detail.instructionSet, expected));
    if (other !== undefined) {
      return {
        check: "attached-set",
        message: `an agent attached line carries ${Array.isArray(other.detail.instructionSet) ? instructionSetLabel(other.detail.instructionSet) : JSON.stringify(other.detail.instructionSet)}, not ${instructionSetLabel(expected)}`,
      };
    }
    if (lines.some((line) => typeof line.detail.prompt !== "string")) {
      return { check: "prompt-file", message: "an agent attached line names no prompt" };
    }
    for (const { digest, text } of prompts) {
      if (text === undefined)
        return { check: "prompt-file", message: `no prompt file for ${digest}` };
      const problem = promptMarkerProblem(text, arm, arms);
      if (problem !== undefined) {
        return { check: problem.check, message: `the prompt ${digest} ${problem.message}` };
      }
    }
    return undefined;
  })();
  return { problem: found, digests };
}

/**
 * `armLogProblem` for a running trial: adds each prompt digest to `digests` and throws
 * `ArmCheckFailed`. A conversation with no line yet waits up to `waitMs` for one, since the log
 * may lag Pi's start.
 */
async function checkAttached({ project, conversationId, arm, arms, digests, waitMs }) {
  const deadline = Date.now() + waitMs;
  let activity;
  for (;;) {
    activity = readActivityLog(project);
    if (attachedLines(activity, conversationId).length > 0 || Date.now() >= deadline) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  const { problem, digests: named } = armLogProblem({
    project,
    conversationId,
    arm,
    arms,
    activity,
  });
  for (const digest of named) digests.add(digest);
  if (problem !== undefined) throw new ArmCheckFailed(problem.check, problem.message);
}

/**
 * `deps.startProject({accounts})` returns `{baseUrl, project, sourceDigest, stop()}`, `project` the
 * project's directory, `sourceDigest` null for a release start; `accounts`, the brief's (recorded
 * in `accounts`), starts the project with auth enabled and the harness signed in as its admin;
 * `deps.openConversation({baseUrl, counters, maxToolCalls, instructionSet})` the driver's
 * conversation;
 * `deps.audit({baseUrl, round, expected, assertions, signal})` a `summarizeRound` result, `expected`
 * every step's label;
 * `deps.openPage({baseUrl, conversationId})` an optional page open on the project, subscribed to the
 * conversation, as `{clientId, close()}`. It is open from each send to the end of the turn, and the
 * message is sent as its `clientId`, so the turn's app requests run in it;
 * `deps.seedRows(project, seeds)` whether the project's database holds every seed as an app row
 * (`seedRowsOf`), read after the last follow-up step's audit for a brief with `seeds` and recorded
 * in `seedRows`. An `ok` needs it true (`trialVerdict`).
 *
 * The build, then each of `brief.followUps` in order, is a step in the one conversation: its
 * message is sent, the latest revision awaited, the revisions the gate accepted during it counted
 * (`revisions`) and the app audited with the step's assertions. Its record lands in `report.build`
 * or `report.followUps` as it starts. A step that cannot end `ok` (`buildVerdict`, `stepVerdict`)
 * sends no further step: a later one would spend tokens to learn nothing.
 *
 * The arm check runs before the first send and after each step: the conversation's row and its
 * `agent attached` lines carry the arm's instruction set, and each prompt they name holds the
 * arm's `promptMarker` and no other arm's. A failed check ends the trial `invalid`, with the
 * check's name in `armCheck`.
 */
export async function runTrial({
  trial,
  brief,
  manifest,
  deps,
  signal,
  serveWaitMs = DEFAULT_SERVE_WAIT_MS,
  attachedWaitMs = DEFAULT_ATTACHED_WAIT_MS,
}) {
  const counters = createCounters();
  const turns = [];
  const instructionSet = armInstructionSet(trial.arm);
  const digests = new Set();
  const report = {
    id: trial.id,
    arm: { id: trial.arm.id, ref: trial.arm.ref, commit: trial.arm.commit, instructionSet },
    briefId: brief.id,
    repetition: trial.repetition,
    block: trial.block,
    position: trial.position,
    model: null,
    reasoning: null,
    manifestModel: manifest.provider.model,
    budget: manifest.budget,
    accounts: brief.accounts === true,
    commit: trial.arm.commit,
    sourceDigest: null,
    conversationId: null,
    status: "inconclusive",
    reason: null,
    armCheck: null,
    promptDigests: [],
    phase: "preparing",
    build: null,
    followUps: [],
    seedRows: null,
    counters,
    refusedMutations: 0,
    questionsCancelled: 0,
    questions: emptyQuestions(),
    dataConfirmations: 0,
    misfitChoices: [],
    diagnostics: {},
    catalogOperations: 0,
    sourceEdits: 0,
    turns,
    totals: summarizeTurns([]),
    landed: [],
  };
  const stop = new AbortController();
  // An interrupted run ends its trial the way a deadline does: the turn is cancelled, Pi stops.
  const interrupt = () => stop.abort(signal.reason);
  signal?.addEventListener("abort", interrupt, { once: true });
  let deadline;
  let service;
  let conversation;
  const checkArm = () =>
    checkAttached({
      project: service.project,
      conversationId: conversation.conversationId,
      arm: trial.arm,
      arms: manifest.arms ?? [trial.arm],
      digests,
      waitMs: attachedWaitMs,
    });
  /**
   * One step with a page open, subscribed to the conversation, as a person has one, its message
   * sent as that page's: the sent turn and the automatic continuations after it, as
   * `{turn, continuations}`. The arm check follows it.
   */
  const sendWithPage = async (kind, message, confirmData = false, mapMisfits) => {
    const page = await deps.openPage?.({
      baseUrl: service.baseUrl,
      conversationId: conversation.conversationId,
    });
    let step;
    try {
      step = await conversation.sendTurn(kind, message, stop.signal, {
        ...(page === undefined ? {} : { from: page.clientId }),
        confirmData,
        mapMisfits,
      });
      turns.push(step.turn, ...step.continuations);
    } finally {
      await page?.close().catch(() => {});
    }
    // Continuations and Pi restarts attach again: each must carry the arm's set.
    await checkArm();
    return step;
  };
  /** The runs no turn waited for since the last step (a step's `untracked`), after its audit. */
  const untrackedSince = () => {
    const untracked = conversation.takeUntracked();
    turns.push(...untracked);
    return { untracked };
  };
  try {
    service = await deps.startProject({ accounts: report.accounts });
    report.sourceDigest = service.sourceDigest;
    conversation = await deps.openConversation({
      baseUrl: service.baseUrl,
      counters,
      maxToolCalls: manifest.budget.maxToolCalls,
      answer: brief.answer,
      ...(trial.arm.instructionSet === undefined ? {} : { instructionSet }),
    });
    report.conversationId = conversation.conversationId;
    const agent = await conversation.startAgent(DEFAULT_START_TIMEOUT_MS);
    report.model = agent.model;
    report.reasoning = agent.reasoning;
    // Before anything is spent: a trial on the wrong model answers no question the manifest asks.
    if (agent.model !== manifest.provider.model) {
      throw new Error(`Pi runs ${agent.model}, not the manifest's ${manifest.provider.model}`);
    }
    // Before anything is spent: a trial that cannot prove its arm's set and prompt counts for none.
    const rowSet = conversation.instructionSet ?? [];
    if (!sameSelection(rowSet, instructionSet)) {
      throw new ArmCheckFailed(
        "snapshot-set",
        `the conversation runs ${instructionSetLabel(rowSet)}, not the arm's ${instructionSetLabel(instructionSet)}`,
      );
    }
    await checkArm();
    let head = await conversation.acceptedHeadSequence();
    const labels = brief.followUps.map(({ expect }) => expect);
    /**
     * One step into `record`: its sent turn and continuations, whether the latest revision was
     * served, the revisions accepted since the last step, the `ask_questions` calls asked and
     * answered in it (`questions`), the held row changes it confirmed (`confirmData` steps only)
     * and its audit round, which looks for every step's label.
     */
    const runStep = async (
      record,
      { kind, message, round, assertions = [], confirmData, mapMisfits },
    ) => {
      const confirmed = counters.dataConfirmations;
      const answered = counters.misfitChoices.length;
      const asked = { ...counters.questions };
      counters.observations.length = 0;
      Object.assign(record, await sendWithPage(kind, message, confirmData, mapMisfits));
      report.phase = "auditing";
      record.servedLatest = await conversation.awaitServed(serveWaitMs, stop.signal);
      const next = await conversation.acceptedHeadSequence();
      record.revisions = revisionsBetween(head, next);
      head = next;
      record.questions = questionsBetween(asked, counters.questions);
      if (kind !== "build") {
        record.dataConfirmations = counters.dataConfirmations - confirmed;
        record.misfitChoices = counters.misfitChoices.slice(answered);
      }
      record.observedOn = observedPaths(counters.observations, record.expect);
      record.round = await deps.audit({
        baseUrl: service.baseUrl,
        round,
        expected: labels,
        assertions,
        signal: stop.signal,
      });
      Object.assign(record, untrackedSince());
    };

    // The deadline covers what the model drives; preparing has no bearing on what a trial costs.
    deadline = setTimeout(
      () => stop.abort(new Error(`Deadline of ${manifest.budget.deadlineMs} ms passed.`)),
      manifest.budget.deadlineMs,
    );

    report.phase = "building";
    report.build = {};
    await runStep(report.build, {
      kind: "build",
      message: buildMessage(brief),
      round: 1,
      assertions: brief.buildAssertions,
      confirmData: false,
    });

    // A step that can no longer be `ok` ends the trial: a later one would learn nothing.
    let settled = buildVerdict(report.build) !== undefined;
    let before = report.build.round;
    for (const [index, step] of brief.followUps.entries()) {
      if (settled || stop.signal.aborted) break;
      report.phase = "following-up";
      const record = { prompt: step.prompt, expect: step.expect };
      report.followUps.push(record);
      // A step that asks for a data change has its held row changes confirmed.
      await runStep(record, {
        kind: "follow-up",
        message: step.prompt,
        round: index + 2,
        assertions: step.assertions,
        confirmData: step.confirmData === true,
        mapMisfits: step.mapMisfits,
      });
      const names = stepNames(brief, index);
      settled = stepVerdict({ step: record, expected: step.expect, before, names }).status !== "ok";
      before = record.round;
    }
    if (report.followUps.length > 0 && brief.seeds !== undefined) {
      report.seedRows = deps.seedRows(service.project, brief.seeds);
    }
    const verdict = trialVerdict({
      brief,
      build: report.build,
      followUps: report.followUps,
      seedRows: report.seedRows,
    });
    report.status = verdict.status;
    report.reason = verdict.reason;
    report.landed = verdict.landed;
    report.phase = "done";
  } catch (error) {
    report.status = error instanceof ArmCheckFailed ? "invalid" : "inconclusive";
    if (error instanceof ArmCheckFailed) report.armCheck = error.check;
    report.reason = error instanceof Error ? error.message : String(error);
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener("abort", interrupt);
    stop.abort();
    await conversation?.close().catch(() => {});
    await service?.stop().catch(() => {});
    report.promptDigests = [...digests];
    report.refusedMutations = counters.refusedMutations;
    report.questionsCancelled = counters.questionsCancelled;
    report.questions = { ...counters.questions };
    report.dataConfirmations = counters.dataConfirmations;
    report.misfitChoices = [...counters.misfitChoices];
    report.diagnostics = counters.diagnostics;
    report.catalogOperations = counters.catalogOperations;
    report.sourceEdits = counters.sourceEdits;
    report.totals = summarizeTurns(turns);
  }
  return report;
}

function revisionsBetween(before, after) {
  return before === null || after === null ? null : after - before;
}
