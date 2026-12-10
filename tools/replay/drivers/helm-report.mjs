/**
 * The helm driver's report from what a run left (README.md in this folder, "The helm driver"): the
 * call rows, the turn rows, the replay log's and the page's records, and when a save reached the page.
 * Pure over its inputs and the replay project's files; `helm.mjs` drives the run.
 */
import { blocksOf } from "../bytes.mjs";
import { journalCounts, journalWindows, readConversation, readJournal } from "../finished-run.mjs";
import { callDifferences, replayNote } from "../../../packages/chat/src/replay.ts";
import { appAnchors } from "../../../packages/project-service/src/replay-responses.ts";
import { BLOCK_SEPARATOR } from "./common.mjs";

/** The one model a replay's conversation may hold a message of: Pi's provider and model ids. */
export const LOOPBACK_MODEL = "karst-replay/replay";

/**
 * Whether turn `turn`'s last served message (`plan`, `servePlan`) went out in full by the replay
 * log's request rows `log`; true for a turn with none.
 */
export function servedTurn(plan, log, turn) {
  const last = plan.turns[turn - 1]?.messages.at(-1);
  return (
    last === undefined ||
    log.some(
      (row) =>
        row.kind === "scripted" &&
        row.stopped !== true &&
        row.turn === turn &&
        row.message === last.index &&
        row.finishedAt !== undefined &&
        row.error === undefined &&
        row.aborted !== true,
    )
  );
}

/**
 * Whether a replay log row is unscripted: answered with no recorded message. A row answered with
 * the stop line, and the held request of a turn the person stopped (`stop`), are not.
 */
export const unscriptedRow = (row) =>
  row.kind !== "scripted" && row.kind !== "stop" && row.stopped !== true;

/** A replay conversation's calls (`readConversation`) by the `call_id` the provider issued. */
export function issuedCalls(run) {
  const found = new Map();
  for (const turn of run?.turns ?? [])
    for (const message of turn.messages)
      for (const call of message.calls) found.set(String(call.toolCallId).split("|")[0], call);
  return found;
}

/** Each model other than the loopback one that a message of the replay's conversation names. */
export function offMachineModels(run) {
  return [
    ...new Set(
      (run?.turns ?? [])
        .flatMap((turn) => turn.messages.map((message) => message.model))
        .filter((model) => model !== LOOPBACK_MODEL),
    ),
  ];
}

/**
 * The fields of a `client-state` or `render-report` body the delivery times read (`kind`, `cursor`,
 * `projectId`), from the whole body; undefined when it is not a JSON object.
 */
export function deliveryBody(text) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof body !== "object" || body === null) return undefined;
  const { kind, cursor, projectId } = body;
  return {
    ...(kind === undefined ? {} : { kind }),
    ...(cursor === undefined ? {} : { cursor }),
    ...(projectId === undefined ? {} : { projectId }),
  };
}

/**
 * One row per person's app write of `scenario.app`, from the replay log's app rows `apps`
 * (`ReplayLogAppRow`): `id` `app <meaning> <invocation id>`, tool `app`, `recorded` and the outcome as a call's
 * (`status` the terminal kind or `refused`, `codes` its code), `differs: ["app"]` when the replay
 * route logged a divergence, `not reached` (`differs: ["sent"]`) when it never ran. Each with its
 * place in `appAnchors` order.
 */
export function appRows(scenario, apps) {
  const anchors = appAnchors(scenario);
  return (scenario.app ?? []).map((write) => {
    const ran = apps.find((row) => row.invocationId === write.invocationId);
    const base = {
      id: `app ${write.meaning} ${write.invocationId}`,
      tool: "app",
      place: anchors.indexOf(write.after),
      recorded: {
        status: write.recorded.terminalKind,
        codes: write.recorded.code === undefined ? [] : [write.recorded.code],
      },
    };
    if (ran === undefined)
      return { ...base, sent: false, skipped: "not reached", differs: ["sent"] };
    const { outcome } = ran;
    const code = "refused" in outcome ? outcome.refused : outcome.code;
    return {
      ...base,
      sent: true,
      returnedAt: ran.at,
      status: "refused" in outcome ? "refused" : outcome.terminalKind,
      codes: code === undefined ? [] : [code],
      ...(ran.divergence === true ? { differs: ["app"] } : {}),
    };
  });
}

/**
 * The report's rows from what the run left: the call rows and their text blocks from the replay
 * project's own conversation file (`readConversation`, `outcomeOf`), its stream and delivery times
 * from the replay log's request rows (`provider.log`) and `plan`, the page's stream rows and requests, and the journal of its
 * own database. A stream the client aborted counts as not delivered. With `error` set, each call
 * after the last one with a result reads `not reached` (`sent` when its arguments streamed) and is
 * no divergence. The person's app writes (`appRows`, from the replay log's app rows `apps`) stand
 * among the call rows at their places; `measured` holds the call rows' measures only. `offMachine` lists
 * the models other than the loopback one the conversation names (`offMachineModels`).
 */
export function buildRows({
  scenario,
  project,
  places,
  provider,
  frames,
  requests,
  consoleLines,
  turns,
  finalCpu,
  stoppedAt,
  dropped = new Set(),
  error,
  apps = [],
}) {
  let run;
  try {
    run = readConversation(project);
  } catch {
    run = undefined;
  }
  const conversationCalls = issuedCalls(run);
  const journal = readJournal(project);
  const journalRows = journal.rows ?? [];
  /** The rows of a call's window, from its stream's start to its result; none without both. */
  const windowOf = (rows, from, to, at = (row) => row.at) =>
    from === undefined || to === undefined
      ? []
      : rows.filter((row) => at(row) >= from && at(row) <= to);
  const omitted = new Map(provider.plan.omitted.map((entry) => [entry.id, entry]));
  /** Each delivered call stream and its request, the last when a request repeated. */
  const streams = new Map();
  for (const request of provider.log)
    for (const stream of request.calls ?? [])
      if (stream.aborted !== true) streams.set(stream.id, { stream, request });
  const nextCpu = (request) =>
    provider.log.find((later) => later.number > request.number && later.cpu !== undefined)?.cpu ??
    turns.find((turn) => turn.turn === request.turn)?.cpuAtEnd ??
    finalCpu;
  const clientStates = requests.filter(
    (row) => row.path.startsWith("/__karst/project/client-state") && row.body !== undefined,
  );
  const renderReports = requests.filter(
    (row) => row.path.startsWith("/__karst/project/render-report") && row.body !== undefined,
  );
  const errors = consoleLines.filter((line) => line.type === "error" || line.type === "pageerror");

  const rows = [];
  const measured = [];
  const texts = new Map();
  let step = 0;
  let message = 0;
  let previousTurn = 0;
  for (const turn of scenario.turns)
    for (const scenarioMessage of turn.messages) {
      message += 1;
      for (const call of scenarioMessage.calls ?? []) {
        const place = places.get(call.id);
        if (place.turn !== previousTurn) {
          previousTurn = place.turn;
          step = 0;
        }
        step += 1;
        const base = { id: call.id, turn: place.turn, step, message, tool: call.tool };
        const recorded = call.recorded === undefined ? {} : { recorded: call.recorded };
        const minted = omitted.get(call.id);
        const found = streams.get(call.id);
        const result = conversationCalls.get(place.callId)?.result;
        if (dropped.has(call.id)) {
          rows.push({ ...base, sent: false, skipped: "dropped", ...recorded });
          measured.push(null);
          continue;
        }
        if (minted !== undefined) {
          rows.push({
            ...base,
            sent: false,
            skipped: `unreplayable: ${minted.paths.join(", ")}`,
            ...recorded,
            differs: ["sent"],
          });
          measured.push(null);
          continue;
        }
        if (result === undefined && found === undefined) {
          rows.push({
            ...base,
            sent: false,
            skipped: "not reached",
            ...recorded,
            ...(call.recorded === undefined ? {} : { differs: ["sent"] }),
          });
          measured.push(null);
          continue;
        }
        const { stream, request } = found ?? { stream: {}, request: undefined };
        const sentAt = stream.streamStartAt;
        const returnedAt = result?.at;
        const content = (result?.content ?? []).filter(
          (block) => block?.type === "text" && typeof block.text === "string",
        );
        if (result !== undefined) {
          measured.push(blocksOf(content));
          texts.set(call.id, content.map((block) => block.text).join(`\n${BLOCK_SEPARATOR}\n`));
        } else measured.push(null);
        const own = windowOf(errors, sentAt, returnedAt, (line) => line.atMs);
        const differs =
          result === undefined
            ? ["result"]
            : callDifferences(call, result.recorded, result.structured);
        const note = result === undefined ? undefined : replayNote(call.recorded, result.recorded);
        rows.push({
          ...base,
          sent: true,
          ...(sentAt === undefined ? {} : { sentAt }),
          ...(stream.argumentsDoneAt === undefined
            ? {}
            : { argumentsDoneAt: stream.argumentsDoneAt }),
          ...(returnedAt === undefined ? {} : { returnedAt }),
          ...pageDelivery(result?.saved, frames, clientStates, renderReports),
          ...(result === undefined ? {} : result.recorded),
          ...recorded,
          ...(differs.length === 0 ? {} : { differs }),
          ...(note === undefined ? {} : { note }),
          journal: journalCounts(windowOf(journalRows, sentAt, returnedAt)),
          console: { errors: own.length, ...(own.length === 0 ? {} : { first: own[0].text }) },
          ...(request?.cpu === undefined || nextCpu(request) === undefined
            ? {}
            : { cpuMs: nextCpu(request) - request.cpu }),
          ...(stream.load === undefined ? {} : { load: stream.load }),
        });
      }
    }
  // The person's app writes, each before the first call row placed after it.
  const writes = appRows(scenario, apps);
  if (writes.length > 0) {
    const anchors = appAnchors(scenario);
    const merged = [];
    let next = 0;
    const flush = (until) => {
      while (next < writes.length && writes[next].place < until) {
        const { place: _place, ...row } = writes[next++];
        merged.push(row);
      }
    };
    for (const row of rows) {
      flush(anchors.indexOf(row.id));
      merged.push(row);
    }
    flush(Number.POSITIVE_INFINITY);
    rows.splice(0, rows.length, ...merged);
  }
  // A failed run: the calls after the last one with a result were not reached, and the run's
  // error, not a divergence, says why.
  if (error !== undefined) {
    const reached = rows.findLastIndex((row) => row.returnedAt !== undefined);
    for (let index = reached + 1; index < rows.length; index++) {
      if (rows[index].tool === "app") continue;
      const { id, turn, step, message, tool, recorded, skipped, sent, sentAt, argumentsDoneAt } =
        rows[index];
      if (skipped === "dropped" || skipped?.startsWith("unreplayable")) continue;
      // A call whose arguments streamed was sent; its result never came.
      rows[index] = {
        id,
        turn,
        step,
        message,
        tool,
        sent,
        ...(sentAt === undefined ? {} : { sentAt }),
        ...(argumentsDoneAt === undefined ? {} : { argumentsDoneAt }),
        skipped: "not reached",
        ...(recorded === undefined ? {} : { recorded }),
      };
    }
  }
  // A stopped run ends its rows at the call it stopped at, with the app writes placed after it.
  let end =
    stoppedAt === undefined ? rows.length : rows.findIndex((row) => row.id === stoppedAt) + 1;
  while (stoppedAt !== undefined && rows[end]?.tool === "app" && rows[end].sent === true) end += 1;
  const kept = rows.slice(0, end);
  const outside = errors.filter(
    (line) =>
      !kept.some(
        (row) =>
          row.sentAt !== undefined &&
          row.returnedAt !== undefined &&
          line.atMs >= row.sentAt &&
          line.atMs <= row.returnedAt,
      ),
  ).length;

  // The replay's own turns: scenario turn N pairs with the replay's turn N when their kinds agree
  // (the driver sent the prompt turns; the service sent the continuation turns). A prompt turn's
  // row comes from the driver's send, a continuation turn's from the replay's conversation.
  const windows = run === undefined ? undefined : journalWindows(run, journalRows);
  const replayed = (run?.turns ?? []).map((turn, index) => ({
    ...turn,
    window: windows.turns[index],
  }));
  const reached = scenario.turns.flatMap((scenarioTurn, index) => {
    const number = index + 1;
    const kind = scenarioTurn.kind ?? "prompt";
    const candidate = replayed[index];
    const own = candidate?.kind === kind ? candidate : undefined;
    const driven = turns.find((turn) => turn.turn === number);
    if (kind === "continuation")
      return own === undefined ? [] : [{ number, kind, scenarioTurn, own, sentAt: own.at }];
    return driven === undefined
      ? []
      : [{ number, kind, scenarioTurn, own, driven, sentAt: driven.sentAt }];
  });
  const turnRows = reached.map(({ number, kind, scenarioTurn, own, driven, sentAt }, index) => {
    const to = reached[index + 1]?.sentAt;
    const inTurn = (at) => at >= sentAt && (to === undefined || at < to);
    const unscripted = provider.log.filter(
      (request) => inTurn(request.at) && unscriptedRow(request),
    ).length;
    const serverFailures = requests.filter(
      (request) =>
        request.path.startsWith("/_server") &&
        (request.failed !== undefined || request.status >= 400) &&
        inTurn(request.atMs),
    ).length;
    const settledAt = own?.end ?? driven?.settledAt;
    return {
      turn: number,
      ...(kind === "continuation" ? { kind } : {}),
      prompt: scenarioTurn.prompt,
      ...(scenarioTurn.route === undefined ? {} : { route: scenarioTurn.route }),
      ...(scenarioTurn.stopped === true ? { stopped: true } : {}),
      sentAt,
      ...(settledAt === undefined ? {} : { settledAt, wallMs: settledAt - sentAt }),
      complete: servedTurn(provider.plan, provider.log, number),
      ...(driven === undefined ? {} : { continuations: driven.continuations ?? 0 }),
      unscripted,
      ...(own?.window === undefined ? {} : { journal: own.window }),
      serverFailures,
      // The driver samples a prompt turn and the continuations the service sent after it.
      ...(driven?.cpuAtEnd === undefined ? {} : { cpuMs: driven.cpuAtEnd - driven.cpuAtStart }),
      ...(driven === undefined ? {} : { load: driven.load }),
    };
  });
  const placeOf = ({
    number,
    at,
    kind,
    turn,
    position,
    message: index,
    retry,
    foreign,
    mismatch,
    aborted,
    error: failure,
  }) => ({
    number,
    at,
    kind,
    ...(turn === undefined ? {} : { turn }),
    ...(position === undefined ? {} : { position }),
    ...(index === undefined ? {} : { message: index }),
    ...(retry ? { retry } : {}),
    ...(foreign === undefined ? {} : { foreign }),
    ...(mismatch === undefined ? {} : { mismatch }),
    ...(aborted ? { aborted } : {}),
    ...(failure === undefined ? {} : { error: failure }),
  });
  return {
    rows: kept,
    // `measured` holds the call rows' measures only, in scenario order.
    measured: measured.slice(0, kept.filter((row) => row.tool !== "app").length),
    texts,
    offMachine: offMachineModels(run),
    ...(run === undefined ? {} : { conversation: run.file }),
    turns: turnRows,
    provider: {
      model: LOOPBACK_MODEL,
      requests: provider.log.length,
      unscripted: provider.log.filter(unscriptedRow).map(placeOf),
      mismatches: provider.log
        .filter((row) => row.mismatch !== undefined || row.error !== undefined)
        .map(placeOf),
      retries: provider.log.filter((row) => row.retry).map(placeOf),
      aborted: provider.log.filter((row) => row.aborted).map(placeOf),
      omitted: provider.plan.omitted,
      dropped: provider.plan.dropped,
    },
    journal:
      journal.rows === undefined
        ? { note: journal.note }
        : {
            ...journalCounts(journalRows),
            ...(windows === undefined ? {} : { before: windows.before }),
          },
    server: { codes: serverCodesOf(requests) },
    console: { errors: errors.length, outsideCalls: outside },
  };
}

/**
 * The codes the page's failed `/_server` answers carried: `{CODE: {path: responses}}`, the path
 * without its query string. A native query writes no journal row, so this is where its refusals show.
 */
function serverCodesOf(requests) {
  const codes = {};
  for (const request of requests) {
    for (const code of request.codes ?? []) {
      const path = request.path.split("?")[0];
      const paths = (codes[code] ??= {});
      paths[path] = (paths[path] ?? 0) + 1;
    }
  }
  return codes;
}

/**
 * When a saved write reached the page, epoch ms: `servedAt`, the first history status the page
 * received that serves its accepted record; `installedAt`, the page's first `client-state` report
 * of its head installed or active; `reportedAt`, the page's first render report of that install's
 * cursor. `clientStates` and `renderReports` are request rows whose `body` is `deliveryBody`'s.
 * Each is absent when the run has none.
 */
export function pageDelivery(saved, frames, clientStates, renderReports) {
  if (saved === undefined) return {};
  const served = frames.find((frame) => frame.kind === "history" && frame.record === saved.record);
  const installed = clientStates.find(
    (row) =>
      row.body.projectId === saved.head &&
      (row.body.kind === "installed" || row.body.kind === "active"),
  );
  const cursor = installed?.body.cursor ?? served?.cursor;
  const reported =
    cursor === undefined
      ? undefined
      : renderReports.find(
          (row) => row.body.cursor?.epoch === cursor.epoch && row.body.cursor.seq === cursor.seq,
        );
  return {
    ...(served === undefined ? {} : { servedAt: Math.round(served.atMs) }),
    ...(installed === undefined ? {} : { installedAt: installed.atMs }),
    ...(reported === undefined ? {} : { reportedAt: reported.atMs }),
  };
}
