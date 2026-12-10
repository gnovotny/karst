/**
 * One Helm conversation over the project gateway's `/__karst/conversations*` routes, as a page
 * drives it (`packages/chat/src/binding.ts`). It needs only `fetch` and a base URL.
 *
 * The route is fixed to `agent`. A project's default route can be the classifier, whose turns can
 * end with no `agent_settled`, and an unset route would measure something other than the arm.
 */
import { applyFrameToTurn, countFrame, createTurn } from "./helpers.mjs";

const CLIENT_HEADER = "x-karst-project-client";
const CONVERSATIONS = "/__karst/conversations";
const HISTORY_COMMANDS = "/__karst/history/commands";
/** The page feed (`PROJECT_BROWSER_PATHS_V1.events`). A request to it keeps its client alive. */
const PROJECT_FEED = "/__karst/project/events";
/**
 * How often the driver asks for its client's feed. The gateway ends a client that asked for none
 * for 10 minutes (`PROJECT_BROWSER_CLIENT_GRACE_MS`), which ends its conversation stream; asking
 * is presence whatever the answer, and every ask restarts that clock.
 */
const PRESENCE_MS = 120_000;
const BOOTSTRAP = /data-project-bootstrap>([^<]+)<\/script>/u;
const COMMAND_TIMEOUT_MS = 30_000;
/** How long a cancelled turn may take to settle before the trial stops waiting. */
const CANCEL_GRACE_MS = 30_000;
/**
 * The page serves before the project finishes opening, and until then the conversation routes answer
 * 404 with this body. A browser's channel retries through it the same way.
 */
const SERVICE_OPENING = "project-helm-unavailable";
const OPENING_TIMEOUT_MS = 900_000;
const OPENING_RETRY_MS = 500;
const DIALOG_METHODS = new Set(["select", "confirm", "input", "editor"]);
/**
 * The server-call codec's value domain (`packages/server-operation/src/canonical-codec.ts`). Its
 * body is canonical JSON with sorted keys, and the service decodes only those exact bytes.
 */
const VALUE_DOMAIN = "karst.server-operation.v1/value";

/**
 * The answers to one `ask_questions` call as Helm's form submits them (`choices-flow.ts`), one
 * `{custom, question, selected}` per question, keys sorted: the option marked `recommended`, else
 * the first option; a question with no options gets `freeText` as custom text. `picks` names how
 * each was answered (`recommended`, `firstOption`, `freeText`).
 */
export function choicesAnswers(questions, freeText) {
  const picks = [];
  const answers = questions.map(({ question, options }) => {
    if (options === undefined || options.length === 0) {
      picks.push("freeText");
      return { custom: freeText, question, selected: [] };
    }
    const recommended = options.find((option) => option.recommended === true);
    picks.push(recommended === undefined ? "firstOption" : "recommended");
    return { custom: "", question, selected: [(recommended ?? options[0]).label] };
  });
  return { encodedValue: `${VALUE_DOMAIN}\n${JSON.stringify(answers)}`, picks };
}

/** The page's client id: the gateway mints one per served document. Undefined until it serves. */
export async function fetchBrowserClientId(baseUrl, { signal, fetchImpl = fetch } = {}) {
  const html = await (await fetchImpl(baseUrl, { signal })).text();
  const payload = BOOTSTRAP.exec(html)?.[1];
  return payload === undefined ? undefined : JSON.parse(payload).browserClientId;
}

/** Split an SSE byte stream into frames; a frame is `{event?, data}`, comments and id lines aside. */
export async function* readSseFrames(body) {
  const decoder = new TextDecoder();
  let buffered = "";
  for await (const chunk of body) {
    buffered += decoder.decode(chunk, { stream: true });
    for (let end = buffered.indexOf("\n\n"); end !== -1; end = buffered.indexOf("\n\n")) {
      const lines = buffered.slice(0, end).split("\n");
      buffered = buffered.slice(end + 2);
      const data = lines.find((line) => line.startsWith("data: "))?.slice(6);
      if (data === undefined) continue;
      const event = lines.find((line) => line.startsWith("event: "))?.slice(7);
      yield { event, data };
    }
  }
}

function describeFailure(failure) {
  return typeof failure === "string" ? failure : JSON.stringify(failure);
}

/**
 * Bootstrap a client, open its stream and create the conversation. `counters` and `onFrame` see
 * every frame of the conversation; `maxToolCalls` caps the conversation's tool calls across turns.
 * `instructionSet`, a list of instruction options, when given goes in the create; the conversation
 * keeps it (nothing is sent before the brief). The returned `instructionSet` is the created
 * conversation's row's: `null` when the row names none, which means the project's options. `answer`, the brief's, is the custom text a free-text
 * `ask_questions` question gets (`choicesAnswers`).
 */
export async function openConversation({
  baseUrl,
  counters,
  maxToolCalls,
  instructionSet,
  answer = "",
  onFrame = () => {},
  fetchImpl = fetch,
  cancelGraceMs = CANCEL_GRACE_MS,
  now = Date.now,
  openingTimeoutMs = OPENING_TIMEOUT_MS,
  openingRetryMs = OPENING_RETRY_MS,
  presenceMs = PRESENCE_MS,
}) {
  const origin = new URL(baseUrl).origin;
  const clientId = await fetchBrowserClientId(baseUrl, { fetchImpl });
  if (clientId === undefined) throw new Error("the page carries no project bootstrap");
  // The driver's client has no page, so no feed of its own: without these asks the gateway ends
  // it 10 minutes after it was minted, mid-turn in a long trial (run 20261127T150010480Z-bab75f).
  const presence = setInterval(() => {
    fetchImpl(new URL(PROJECT_FEED, baseUrl), {
      signal: AbortSignal.timeout(COMMAND_TIMEOUT_MS),
      headers: { [CLIENT_HEADER]: clientId, accept: "text/event-stream" },
    })
      .then((response) => response.body?.cancel())
      .catch(() => {});
  }, presenceMs);
  presence.unref?.();

  const abortStream = new AbortController();
  let conversationId;
  let snapshot = false;
  let settled = 0;
  /**
   * The service's `continuation` decisions (`none`, `starting`), one per settle in order: the k-th
   * belongs to the k-th `agent_settled`. A `starting` one carries the continuation's turn.
   */
  const decisions = [];
  let endedAction = null;
  let streamLost = null;
  /** The turn whose Pi run is in progress, from its `agent_start` to its `agent_settled`. */
  let running = null;
  /** The turn whose run starts next: a sent message's, or a continuation Helm is starting. */
  let awaiting = null;
  /** Runs no turn waited for (one Helm reported not started, say), until the trial takes them. */
  let untracked = [];
  /** The turn of the latest settle, whose decision comes next. */
  let settledOwner = null;
  const track = (turn) => ({ turn, openTools: new Map(), budgetExceeded: false, started: false });
  let requests = 0;
  const waiters = new Set();
  const notify = () => {
    for (const wake of waiters) wake();
    waiters.clear();
  };

  /** Resolves when `predicate` holds or `signal` aborts. */
  const until = async (predicate, signal) => {
    signal.addEventListener("abort", notify, { once: true });
    try {
      while (!predicate() && !signal.aborted) {
        await new Promise((resolve) => waiters.add(resolve));
      }
    } finally {
      signal.removeEventListener("abort", notify);
    }
  };

  /** `from`: the client id the request is sent as, the driver's own by default. */
  const post = async (
    path,
    body,
    signal = AbortSignal.timeout(COMMAND_TIMEOUT_MS),
    from = clientId,
  ) => {
    const response = await fetchImpl(new URL(path, baseUrl), {
      method: "POST",
      signal,
      headers: { origin, "content-type": "application/json", [CLIENT_HEADER]: from },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    try {
      return JSON.parse(text);
    } catch {
      return { ok: false, failure: `${path} answered ${response.status}: ${text.slice(0, 500)}` };
    }
  };

  const command = (body, signal, from) =>
    post(
      `${CONVERSATIONS}/${encodeURIComponent(conversationId)}/commands`,
      { id: `live-brief-${++requests}`, command: body },
      signal,
      from,
    );

  const cancelTurn = () => {
    command({ type: "cancel" }).catch(() => {});
  };

  /**
   * The step sent with `confirmData`, a follow-up whose brief asks to change stored values, as
   * `{mapMisfits}` (the step's old enum value to new one, or undefined); null outside one. Only during it is a data tool's held row change (a `row-hold`
   * question) confirmed and a save's misfits (a `preview` question) answered.
   */
  let dataStep = null;

  const questionPath = (question, action) =>
    `/__karst/program/questions/${encodeURIComponent(question.questionId)}/${action}`;

  /**
   * A question the harness does not answer (an `await_program` form, a dialog, a held row change
   * or misfit question outside a `confirmData` step, an answer the service refused): cancel it and count it. A
   * `choices` question (`ask_questions`) has no Cancel, so it is skipped ("Use your defaults").
   */
  const cancelQuestion = (frame) => {
    counters.questionsCancelled += 1;
    const question = frame.kind === "action" ? frame.action.question : undefined;
    const sent =
      question !== undefined
        ? post(questionPath(question, question.kind === "choices" ? "skip" : "cancel"), {
            mountId: "chat",
          })
        : command({ type: "extension_ui_response", id: frame.event.id, cancelled: true });
    // A question left open would hold the turn until its deadline. A closed one holds nothing.
    sent
      .then((reply) => {
        if (reply?.failure !== undefined) cancelTurn();
      })
      .catch(cancelTurn);
  };

  /**
   * Answer an `ask_questions` call through the route Helm's form submits to, with each question's
   * recommended option, else its first, else the brief's `answer` (`choicesAnswers`), and count
   * it. An answer the service does not take leaves the question to the defaults (`cancelQuestion`).
   */
  const answerChoices = (frame) => {
    const { question } = frame.action;
    counters.questions.asked += 1;
    const { encodedValue, picks } = choicesAnswers(question.questions, answer);
    post(questionPath(question, "submit"), { mountId: "chat", encodedValue })
      .then((reply) => {
        if (reply?.ok !== true) return cancelQuestion(frame);
        counters.questions.answered += 1;
        for (const pick of picks) counters.questions[pick] += 1;
      })
      .catch(() => cancelQuestion(frame));
  };

  /**
   * Confirm a held row change as the person's card does (`confirm_operation`) and count it. A
   * confirmation that does not save leaves the question to be cancelled like any other.
   */
  const confirmRowHold = (frame) => {
    const operationId = frame.action.question.hold?.operationId;
    if (typeof operationId !== "string") return cancelQuestion(frame);
    command({ type: "confirm_operation", operationId })
      .then((reply) => {
        if (reply?.ok === true && reply.data?.status === "saved") counters.dataConfirmations += 1;
        else cancelQuestion(frame);
      })
      .catch(() => cancelQuestion(frame));
  };

  /**
   * Answer a save's `preview` question that lists misfits as the person's card does
   * (`answer_preview`), only as the brief says: every misfit is an `enum` misfit whose old value
   * is a key of the step's `mapMisfits` and whose `map-value` options include that key's value,
   * and each maps there. The choices are recorded in `misfitChoices`. A step without `mapMisfits`,
   * any other misfit, a question that also asks admission or renames, or an answer not taken is
   * cancelled: a mapping the brief does not name could hide a wrong change.
   */
  const answerMisfits = (frame) => {
    const { question } = frame.action;
    const misfits = question.shape?.misfits;
    const map = dataStep?.mapMisfits;
    const target = (misfit) =>
      misfit?.kind === "enum" &&
      typeof misfit.value === "string" &&
      Object.hasOwn(map, misfit.value)
        ? map[misfit.value]
        : undefined;
    const maps = (misfit) => {
      const to = target(misfit);
      return (
        to !== undefined &&
        misfit.options?.some((option) => option.action === "map-value" && option.to === to) === true
      );
    };
    if (
      map === undefined ||
      question.admission !== undefined ||
      !Array.isArray(misfits) ||
      misfits.length === 0 ||
      !misfits.every(maps)
    ) {
      return cancelQuestion(frame);
    }
    const chosen = misfits.map((misfit) => ({ misfit: misfit.id, to: target(misfit) }));
    const choices = Object.fromEntries(
      chosen.map(({ misfit, to }) => [misfit, { action: "map-value", to }]),
    );
    command({ type: "answer_preview", questionId: question.questionId, choices })
      .then((reply) => {
        if (reply?.ok !== true || reply.data?.status !== "taken") return cancelQuestion(frame);
        counters.misfitChoices.push(...chosen);
      })
      .catch(() => cancelQuestion(frame));
  };

  const outcomeOf = (current) => {
    if (current.budgetExceeded) return "budget-exceeded";
    if (current.turn.lastStopReason === "error") return "error";
    if (current.turn.lastStopReason === "aborted") return "aborted";
    return "finished";
  };

  const handle = (frame) => {
    onFrame(frame);
    countFrame(counters, frame);
    if (running !== null) applyFrameToTurn(running.turn, frame, now(), running.openTools);
    if (frame.kind === "snapshot") snapshot = true;
    if (frame.kind === "event" && frame.event.type === "agent_start" && running === null) {
      // The awaited turn's run, or one no turn waited for: its calls count against the budget too.
      if (awaiting === null) {
        awaiting = track(createTurn("untracked", now()));
        untracked.push(awaiting.turn);
      }
      running = awaiting;
      awaiting = null;
      running.started = true;
      if (running.turn.kind !== "build" && running.turn.kind !== "follow-up") {
        running.turn.startedAt = now();
      }
    }
    if (frame.kind === "event" && frame.event.type === "agent_settled") {
      settled += 1;
      // Pi settles a run that failed before `agent_start` without one: it is the awaited turn's.
      const owner = running ?? awaiting;
      settledOwner = owner;
      if (owner !== null) {
        owner.settle = settled;
        if (owner.turn.kind === "untracked") {
          owner.turn.outcome = outcomeOf(owner);
          owner.turn.wallMs = now() - owner.turn.startedAt;
        }
      }
      if (owner === awaiting) awaiting = null;
      running = null;
    }
    if (frame.kind === "action" && frame.action.type === "continuation") {
      const { outcome, details, error } = frame.action;
      if (outcome === "not-started") {
        const next = decisions.at(-1)?.next;
        if (next !== undefined) next.notStarted = { error: error ?? null };
        if (awaiting === next) awaiting = null;
      } else if (outcome === "starting") {
        // An untracked turn's continuation is untracked too.
        const kind = settledOwner?.turn.kind === "untracked" ? "untracked" : "continuation";
        const turn = createTurn(kind, now());
        turn.details = { kind: details?.kind, count: details?.count, limit: details?.limit };
        if (kind === "untracked") untracked.push(turn);
        awaiting = track(turn);
        decisions.push({ outcome, next: awaiting });
      } else {
        decisions.push({ outcome });
      }
    }
    if (frame.kind === "action" && frame.action.type === "ended") endedAction = frame.action;
    if (frame.kind === "action" && frame.action.type === "question-opened") {
      const kind = frame.action.question?.kind;
      if (kind === "choices") answerChoices(frame);
      else if (dataStep !== null && kind === "row-hold") confirmRowHold(frame);
      else if (dataStep !== null && kind === "preview") answerMisfits(frame);
      else cancelQuestion(frame);
    }
    if (
      frame.kind === "event" &&
      frame.event.type === "extension_ui_request" &&
      DIALOG_METHODS.has(frame.event.method)
    ) {
      cancelQuestion(frame);
    }
    if (
      running !== null &&
      !running.budgetExceeded &&
      frame.kind === "event" &&
      frame.event.type === "tool_execution_start" &&
      counters.toolCalls > maxToolCalls
    ) {
      running.budgetExceeded = true;
      cancelTurn();
    }
    notify();
  };

  const openStream = async () => {
    const openingDeadline = now() + openingTimeoutMs;
    for (;;) {
      const opened = await fetchImpl(new URL(`${CONVERSATIONS}/events`, baseUrl), {
        signal: abortStream.signal,
        headers: { [CLIENT_HEADER]: clientId, accept: "text/event-stream" },
      });
      if (opened.status !== 404) {
        if (opened.status !== 200 || opened.body === null) {
          throw new Error(`the conversation stream was refused with ${opened.status}`);
        }
        return opened;
      }
      const body = await opened.text();
      if (body !== SERVICE_OPENING) {
        throw new Error(`the conversation stream was refused with 404: ${body}`);
      }
      if (now() > openingDeadline) throw new Error("the project did not finish opening");
      await new Promise((resolve) => setTimeout(resolve, openingRetryMs));
    }
  };
  let response;
  try {
    response = await openStream();
  } catch (error) {
    clearInterval(presence);
    throw error;
  }
  /**
   * Why a stream that ended on its own ended: when the gateway ended the driver's client, its
   * requests answer `project-client-refused`, which says so; otherwise the stream just ended.
   */
  const lostStreamCause = async () => {
    const probe = await fetchImpl(new URL(CONVERSATIONS, baseUrl), {
      signal: AbortSignal.any([abortStream.signal, AbortSignal.timeout(COMMAND_TIMEOUT_MS)]),
      headers: { origin, [CLIENT_HEADER]: clientId },
    }).catch(() => undefined);
    const refused =
      probe?.status === 403 && (await probe.text()).trim() === "project-client-refused";
    return refused
      ? "the service ended the harness's client (project-client-refused), which ended its conversation stream"
      : "the conversation stream ended";
  };
  const streaming = (async () => {
    try {
      for await (const { event, data } of readSseFrames(response.body)) {
        if (event === "history") continue;
        const frame = JSON.parse(data);
        if (conversationId !== undefined && frame.conversationId !== conversationId) continue;
        if (event === "unavailable") {
          streamLost = `conversation unavailable: ${describeFailure(frame.error)}`;
          break;
        }
        handle(frame);
      }
      if (streamLost === null && !abortStream.signal.aborted) {
        const cause = await lostStreamCause();
        // A `close()` during the probe ended the stream on purpose.
        if (!abortStream.signal.aborted) streamLost = cause;
      }
      if (!abortStream.signal.aborted) streamLost ??= "the conversation stream ended";
    } catch (error) {
      if (!abortStream.signal.aborted) streamLost = String(error?.message ?? error);
    }
    clearInterval(presence);
    notify();
  })();

  /** Create the conversation and read its row; on any throw the stream and its presence asks end. */
  const create = async () => {
    const created = await post(CONVERSATIONS, {
      id: "live-brief-create",
      kind: "helm",
      route: "agent",
      ...(instructionSet === undefined ? {} : { instructionSet }),
    });
    if (created.ok !== true) {
      throw new Error(`conversation create refused: ${describeFailure(created.error)}`);
    }
    conversationId = created.conversationId;
    // A create subscribes the requesting client, so its snapshot arrives on the open stream.
    await until(() => snapshot || streamLost !== null, AbortSignal.timeout(COMMAND_TIMEOUT_MS));
    if (!snapshot) throw new Error(`no conversation snapshot: ${streamLost ?? "timed out"}`);
    // The snapshot state holds no instruction set; the conversation's row does, when not the project's.
    const listed = await fetchImpl(new URL(CONVERSATIONS, baseUrl), {
      signal: AbortSignal.timeout(COMMAND_TIMEOUT_MS),
      headers: { origin, [CLIENT_HEADER]: clientId },
    });
    const found = listed.ok
      ? (await listed.json()).sessions?.find((item) => item.id === conversationId)
      : undefined;
    if (found === undefined) {
      throw new Error(`the conversation list (${listed.status}) has no row for ${conversationId}`);
    }
    return found;
  };
  let row;
  try {
    row = await create();
  } catch (error) {
    abortStream.abort();
    await streaming;
    throw error;
  }

  /** Start Pi without a prompt and read the model it runs: nothing is spent yet. */
  const startAgent = async (timeoutMs) => {
    const started = await command({ type: "start" }, AbortSignal.timeout(timeoutMs));
    if (started.ok !== true) {
      throw new Error(`agent start refused: ${describeFailure(started.failure)}`);
    }
    const state = await command({ type: "get_state" });
    if (state.ok !== true) throw new Error(`get_state refused: ${describeFailure(state.failure)}`);
    const model = state.data?.model;
    return {
      model: model === undefined ? null : `${model.provider}/${model.id}`,
      reasoning: state.data?.thinkingLevel ?? null,
    };
  };

  /** Ends `current`'s turn record; a continuation that never started ran for no time. */
  const endTurn = (current, outcome, error) => {
    if (running === current) running = null;
    if (awaiting === current) awaiting = null;
    const { turn } = current;
    turn.wallMs = turn.kind === "continuation" && !current.started ? 0 : now() - turn.startedAt;
    turn.outcome = outcome;
    if (error !== undefined && error !== null) turn.error = error;
    return turn;
  };

  /**
   * Wait for `current`'s turn to settle, a continuation's `not-started`, a lost stream, Pi's exit or
   * `signal`. A turn that overran its tool budget was cancelled; it gets a grace to settle. Returns
   * `[outcome, error?]`.
   */
  const awaitTurn = async (current, signal) => {
    const finished = () =>
      current.settle !== undefined ||
      current.notStarted !== undefined ||
      endedAction !== null ||
      streamLost !== null;
    const grace = new AbortController();
    let graceTimer;
    await until(
      () => {
        if (current.budgetExceeded && graceTimer === undefined) {
          graceTimer = setTimeout(() => grace.abort(), cancelGraceMs);
        }
        return finished();
      },
      AbortSignal.any([signal, grace.signal]),
    );
    clearTimeout(graceTimer);
    if (signal.aborted && !finished()) {
      cancelTurn();
      return ["deadline"];
    }
    if (current.budgetExceeded) return ["budget-exceeded"];
    if (current.settle !== undefined) return [outcomeOf(current)];
    // No error: overtaken (a person's command, a cancel, a restart or shutdown).
    if (current.notStarted !== undefined) {
      const { error } = current.notStarted;
      return error === null ? ["overtaken"] : ["not-started", error];
    }
    if (endedAction !== null) {
      return ["session-ended", describeFailure(endedAction.diagnostic ?? "Pi exited")];
    }
    return ["stream-lost", streamLost];
  };

  /**
   * Send one message and wait for its `agent_settled`, a lost stream, Pi's exit or `signal`; then
   * for the automatic continuations that follow it. Helm publishes a `continuation` decision for
   * every settle before any later Pi event: `none` ends the step, `starting` runs a continuation
   * turn, which ends at its own settle (then its decision is awaited), at `not-started`, Pi's exit,
   * a lost stream or `signal`. Each settled turn records its decision; `not-seen` when `signal` or
   * the stream ended the wait first (a Helm that publishes none waits out `signal`). Returns
   * `{turn, continuations}`.
   *
   * `from`: the client id of the page the message is sent as, the one Helm would send it with.
   * The service runs the turn's app requests, its continuations' included, in the document that
   * sent its message; the driver's own client is no page, so without `from` they answer
   * `app-detached`. `confirmData`: confirm the step's held row changes (`confirmRowHold`) and map
   * its save's enum misfits as `mapMisfits` names them (`answerMisfits`).
   */
  const sendTurn = async (
    kind,
    message,
    signal,
    { from, confirmData = false, mapMisfits } = {},
  ) => {
    dataStep = confirmData ? { mapMisfits } : null;
    try {
      return await sendStep(kind, message, signal, from);
    } finally {
      dataStep = null;
    }
  };

  const sendStep = async (kind, message, signal, from) => {
    const turn = createTurn(kind, now());
    awaiting = track(turn);
    const current = awaiting;
    const continuations = [];
    const step = () => ({ turn, continuations });

    try {
      const sent = await command({ type: "send", message }, signal, from);
      if (sent.ok !== true) {
        endTurn(current, "send-refused", describeFailure(sent.failure));
        return step();
      }
      if (sent.data?.queued === true) {
        endTurn(current, "send-queued");
        return step();
      }
    } catch (error) {
      if (signal.aborted) {
        cancelTurn();
        endTurn(current, "deadline");
      } else endTurn(current, "send-refused", String(error?.message ?? error));
      return step();
    }
    endTurn(current, ...(await awaitTurn(current, signal)));
    // A settled turn's decision is the one of its settle (the k-th belongs to the k-th).
    for (let latest = current; latest.settle !== undefined;) {
      const { settle } = latest;
      await until(
        () => decisions.length >= settle || endedAction !== null || streamLost !== null,
        signal,
      );
      const decision = decisions[settle - 1];
      latest.turn.decision = decision?.outcome ?? "not-seen";
      if (decision?.next === undefined) break;
      continuations.push(decision.next.turn);
      latest = decision.next;
      endTurn(latest, ...(await awaitTurn(latest, signal)));
    }
    return step();
  };

  /** The runs no turn waited for since the last call, in order (see `untracked`). */
  const takeUntracked = () => {
    const taken = untracked;
    untracked = [];
    return taken;
  };

  /**
   * The client history is read as: the driver's own, until its stream is lost. The gateway may
   * have ended that client (its stream then ended with it), so a fresh one is minted once.
   */
  let historyClient = clientId;
  const readHistory = async (query) => {
    if (streamLost !== null && historyClient === clientId) {
      const signal = AbortSignal.timeout(COMMAND_TIMEOUT_MS);
      historyClient = (await fetchBrowserClientId(baseUrl, { signal, fetchImpl })) ?? clientId;
    }
    const reply = await post(
      HISTORY_COMMANDS,
      { kind: "read_history", query },
      undefined,
      historyClient,
    );
    if (reply.outcome !== "served") {
      throw new Error(`history refused: ${JSON.stringify(reply.diagnostics ?? reply)}`);
    }
    return reply.value;
  };

  /** The newest accepted revision's sequence; a difference counts the revisions between. */
  const acceptedHeadSequence = async () => {
    const value = await readHistory({ kind: "revisions", limit: 1 });
    return (value.page ?? value).entries[0]?.sequence ?? null;
  };

  /** Whether the latest accepted revision reaches the page within `timeoutMs`. */
  const awaitServed = async (timeoutMs, signal) => {
    const deadline = now() + timeoutMs;
    for (;;) {
      const value = await readHistory({ kind: "status", waitForDeliveryMs: 5_000 });
      const { latest, served } = value.status ?? value;
      if (
        latest !== null &&
        served !== null &&
        served.selector.acceptedRevisionId === latest.acceptedRevisionId &&
        served.selector.acceptedRecordId === latest.acceptedRecordId
      ) {
        return true;
      }
      if (now() >= deadline || signal?.aborted) return false;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  };

  const close = async () => {
    abortStream.abort();
    await streaming;
  };

  return {
    clientId,
    conversationId,
    instructionSet: row.instructionSet ?? null,
    startAgent,
    sendTurn,
    takeUntracked,
    acceptedHeadSequence,
    awaitServed,
    close,
  };
}
