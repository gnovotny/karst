/**
 * The replay provider's core, with no transport: it checks a scenario, plans what it serves, places
 * each OpenAI Responses request by its input history and answers it with the recorded message as
 * Responses events written to a sink. `tools/replay/scripted-provider.mjs` serves it over
 * `node:http`; `tools/replay/README.md` ("The helm driver") states its rules.
 *
 * It imports nothing and uses erasable TypeScript only, so `tools/replay` loads it under Node's
 * type stripping.
 */

// ---------------------------------------------------------------------------------------------
// Scenario
// ---------------------------------------------------------------------------------------------

/** A scenario call's recorded result: the fields a replay compares. */
export interface ScenarioRecorded {
  readonly status?: string;
  readonly codes?: readonly string[];
  readonly rendered?: { readonly outcome: string; readonly reason?: string };
}

export interface ScenarioCall {
  readonly id: string;
  readonly tool: string;
  readonly arguments?: Readonly<Record<string, unknown>>;
  readonly fixedBytes?: number;
  readonly recorded?: ScenarioRecorded;
  readonly group?: string;
  readonly answer?: ScenarioAnswer;
  /**
   * `photo_search` and `photo_use`: the recorded `structuredContent` a replay answers with;
   * `data_create`: the ids its recorded result created, which a replay writes in place of new ones;
   * `app_act`: its recorded step results, whose refusals a replay answers in place of running them.
   */
  readonly result?: ScenarioPhotoResult | ScenarioRowsResult | ScenarioActResult;
  /** The minted values the call sends, each taken from the replay's own result of an earlier call. */
  readonly translate?: readonly ScenarioTranslation[];
}

/** A `data_create` call's recorded row ids, one per row of its `data`, in order. */
export interface ScenarioRowsResult {
  readonly ids: readonly string[];
}

/**
 * An `app_act` call's recorded step results (`AppStepResultV1`, `app-tools-contract.ts`), in order:
 * a step recorded with another outcome than `ok` is not run in a replay; the tab answers its
 * recorded result.
 */
export interface ScenarioActResult {
  readonly steps: readonly Readonly<Record<string, unknown>>[];
}

/**
 * One minted argument value and where the replay finds its own: `path`, the argument (as
 * `unreplayable` names it, `arguments.operations[0].id`); `from`, the earlier call whose result
 * returned it; `at`, a JSON pointer into that result's JSON text (`resultJson`). A value holding a
 * roster id (`b3:<32 hex>:`) takes only the roster id of the string at `at`.
 */
export interface ScenarioTranslation {
  readonly path: string;
  readonly from: string;
  readonly at: string;
}

/** A photo tool's recorded `structuredContent` (`@karst/authoring-surface` `photo-tools.ts`). */
export interface ScenarioPhotoResult {
  readonly revision?: number;
  readonly outcome: "ok" | "refused";
  readonly photos: readonly Readonly<Record<string, unknown>>[];
  readonly diagnostics: readonly Readonly<Record<string, unknown>>[];
}

/**
 * The person's recorded answer to a call that waits for them (README, Scenario): `ask_questions`
 * takes `{answers}` (one `{question, selected, custom}` per question, in order) or `{skipped:
 * true}`; `await_program` takes `{value}` (the form's value as JSON, with `encoded`, the recorded
 * result's codec bytes, which keep what JSON loses: a Date, an undefined field) or `{cancelled:
 * true}`. A
 * streamed save (`source_edit`, `application_write`, `apply_patch`) takes `{preview}`: what the
 * person sent with `answer_preview` to the questions its preview asked, less `questionId`. A row
 * request that held rows (`data_update`, `data_remove`) takes `{confirm: true}` or `{decline:
 * true}`.
 */
export type ScenarioAnswer =
  | {
      readonly answers: readonly {
        readonly question: string;
        readonly selected: readonly string[];
        readonly custom: string;
      }[];
    }
  | { readonly skipped: true }
  | { readonly value: unknown; readonly encoded?: string }
  | { readonly cancelled: true }
  | { readonly confirm: true }
  | { readonly decline: true }
  | {
      readonly preview: {
        readonly consent?: boolean;
        readonly choices?: Readonly<Record<string, ScenarioMisfitChoice>>;
        readonly renames?: Readonly<Record<string, ScenarioRenameAnswer>>;
      };
    };
/** A misfit choice by misfit id (`HistoryShapeMisfitChoiceV1`). */
export type ScenarioMisfitChoice =
  | { readonly action: "map-value"; readonly to: string }
  | { readonly action: "set-value"; readonly value: unknown }
  | {
      readonly action:
        | "remove-value"
        | "delete-rows"
        | "keep-one"
        | "delete-retained-column"
        | "delete-removed";
    };
/** A rename answer by rename question id (`HistoryShapeRenameAnswerV1`). */
export type ScenarioRenameAnswer =
  | { readonly action: "rename"; readonly to: string }
  | { readonly action: "unrelated" };

export interface ScenarioMessage {
  readonly ms?: number;
  readonly text?: string;
  readonly reasoning?: string;
  readonly calls?: readonly ScenarioCall[];
}

/**
 * A scenario turn. A `prompt` turn (the default) is the person's message; a `continuation` turn is
 * the automatic continuation Karst sent after the turn before it: `prompt` is its recorded note and
 * `details` its `karst-continuation` record's details, both sent as recorded, and it has no
 * `route`. `stopped`: the person stopped the turn after its last message's calls returned.
 */
export interface ScenarioTurn {
  readonly kind?: "prompt" | "continuation";
  readonly prompt: string;
  readonly route?: string;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly stopped?: true;
  readonly messages: readonly ScenarioMessage[];
}

/**
 * One of the person's writes through the app, from a recorded journal row (design replay-fidelity
 * 4.6): the call the replay sends again with the recorded `invocationId`, so its rows get their
 * recorded ids. `after` is the scenario call whose result precedes it, `t<N>` for a write after
 * turn N's prompt and before its first call, or `start`. `args` is the row's encoded arguments,
 * `meaning` the callable's meaning, `recorded` its terminal kind and, when it did not succeed, its
 * diagnostic code.
 */
export interface ScenarioAppWrite {
  readonly after: string;
  readonly invocationId: string;
  readonly callableId: string;
  readonly version: string;
  readonly args: string;
  readonly meaning: string;
  readonly recorded: { readonly terminalKind: string; readonly code?: string };
}

/** A replay scenario (`tools/replay/README.md`, Scenario). */
export interface Scenario {
  readonly replay?: { readonly title: string; readonly description: string };
  readonly source?: Readonly<Record<string, string>>;
  readonly start: {
    readonly files?: Readonly<Record<string, string>>;
    readonly starter?: string;
    readonly database?: string;
    readonly sourceMode?: string;
    readonly envKeys?: readonly string[];
  };
  readonly turns: readonly ScenarioTurn[];
  /** The person's writes through the app, in recorded order. */
  readonly app?: readonly ScenarioAppWrite[];
  readonly expect?: readonly (string | Readonly<Record<string, string>>)[];
  readonly nodes?: readonly string[];
}

/** The sources a call's result bytes are counted under (README, Result bytes). */
export const GROUPS = Object.freeze([
  "source-read",
  "guidance",
  "node-read",
  "module-text",
  "template-search",
  "template-read",
  "other",
]);

/** The checks of `expect`: a bare name, or a name with the one value it takes. */
export const EXPECT_CHECKS: Readonly<Record<string, RegExp | null>> = Object.freeze({
  "no-diagnostic": /^KST_[A-Z0-9_]+$/u,
  "no-journal": /^KST_[A-Z0-9_]+$/u,
  rendered: /^shown$/u,
  "no-refused-write": null,
  "no-console-error": null,
  "no-divergence": null,
  "no-unscripted": null,
});

const SCENARIO_FIELDS = ["replay", "source", "start", "turns", "app", "expect", "nodes"];
const APP_FIELDS = [
  "after",
  "invocationId",
  "callableId",
  "version",
  "args",
  "meaning",
  "recorded",
];
const APP_RECORDED_FIELDS = ["terminalKind", "code"];

/**
 * The places an app write can follow, in play order: `start`, then per turn `t<N>` and the turn's
 * calls. A write's place is its index here.
 */
export function appAnchors(scenario: Pick<Scenario, "turns">): readonly string[] {
  return [
    "start",
    ...scenario.turns.flatMap((turn, index) => [
      `t${String(index + 1)}`,
      ...turn.messages.flatMap((message) => (message.calls ?? []).map((call) => call.id)),
    ]),
  ];
}
const REPLAY_FIELDS = ["title", "description"];
const SOURCE_FIELDS = ["project", "karst", "model", "name"];
const START_FIELDS = ["files", "starter", "database", "sourceMode", "envKeys"];
const TURN_FIELDS = ["kind", "prompt", "route", "details", "stopped", "messages"];
const MESSAGE_FIELDS = ["ms", "text", "reasoning", "calls"];

/**
 * A `karst-continuation` record's details, as Helm's service decodes them
 * (`ownHelmContinuationDetailsV1` in `@karst/chat/protocol`, which this core cannot import; a
 * test holds the two to the same rules): `{v: 1, kind, triggerTurn: true, count, limit}`, `kind`
 * one of `CONTINUATION_KINDS`, `limit` 1 to 3 and `count` 1 to `limit`, and no other field.
 */
export const CONTINUATION_KINDS = ["plan", "next-step", "home-page", "unfinished", "stopped-call"];
const CONTINUATION_LIMIT = 3;
const DETAILS_FIELDS = ["v", "kind", "triggerTurn", "count", "limit"];

/** Why `value` is not a continuation's details, or undefined when it is. */
function continuationDetailsFault(value: unknown): string | undefined {
  const expected =
    "must be the continuation's details {v: 1, kind, triggerTurn: true, count, limit}";
  if (!isRecord(value)) return expected;
  const extra = Object.keys(value).find((key) => !DETAILS_FIELDS.includes(key));
  if (extra !== undefined) return `${expected}; ${extra} is not one of them`;
  const whole = (n: unknown): n is number => Number.isSafeInteger(n);
  if (
    value.v !== 1 ||
    !CONTINUATION_KINDS.includes(value.kind as string) ||
    value.triggerTurn !== true ||
    !whole(value.limit) ||
    value.limit < 1 ||
    value.limit > CONTINUATION_LIMIT ||
    !whole(value.count) ||
    value.count < 1 ||
    value.count > value.limit
  )
    return expected;
  return undefined;
}

const CALL_FIELDS = [
  "id",
  "tool",
  "arguments",
  "fixedBytes",
  "recorded",
  "group",
  "answer",
  "result",
  "translate",
];
/** The tools a replay answers with the call's recorded `result`, never by running them. */
export const PHOTO_TOOLS: ReadonlySet<string> = new Set(["photo_search", "photo_use"]);
/** The tool whose recorded `result` holds the row ids a replay writes (`ScenarioRowsResult`). */
export const ROWS_TOOL = "data_create";
/** The tool whose recorded `result` holds the step results a replay answers (`ScenarioActResult`). */
export const ACT_TOOL = "app_act";
const TRANSLATE_FIELDS = ["path", "from", "at"];
/** A JSON pointer (RFC 6901). */
const POINTER = /^(\/[^/]*)*$/u;
const PHOTO_RESULT_OUTCOMES: readonly unknown[] = ["ok", "refused"];
/** The answer forms each held tool takes, by the form's one key. */
const ANSWER_FORMS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  ask_questions: ["answers", "skipped"],
  await_program: ["value", "cancelled"],
  source_edit: ["preview"],
  application_write: ["preview"],
  apply_patch: ["preview"],
  data_update: ["confirm", "decline"],
  data_remove: ["confirm", "decline"],
});
const PREVIEW_FIELDS = ["consent", "choices", "renames"];
/** The codec's value domain (`CODEC_DOMAIN_VALUE`, `@karst/server-operation`), a Date-holding one included. */
const CODEC_VALUE = "karst.server-operation.v1/value";
/** A misfit choice's field beside `action`, by action: `null` when it has none. */
const CHOICE_FIELDS: Readonly<Record<string, string | null>> = Object.freeze({
  "map-value": "to",
  "set-value": "value",
  "remove-value": null,
  "delete-rows": null,
  "keep-one": null,
  "delete-retained-column": null,
  "delete-removed": null,
});
/** A rename answer's field beside `action`, by action. */
const RENAME_FIELDS: Readonly<Record<string, string | null>> = Object.freeze({
  rename: "to",
  unrelated: null,
});
const ANSWERED_FIELDS = ["question", "selected", "custom"];
const RECORDED_FIELDS = ["status", "codes", "rendered"];
const RENDERED_FIELDS = ["outcome", "reason"];

type Json = Readonly<Record<string, unknown>>;

/** The two reference forms, by their naming key, with their fields. */
const REFERENCE_FORMS: Readonly<Record<"$result" | "$text", readonly string[]>> = Object.freeze({
  $result: ["$result", "pointer"],
  $text: ["$text", "match"],
});
/** A `$text` expression's flags: `^` and `$` match at each line of the joined text. */
const MATCH_FLAGS = "mu";

const isRecord = (value: unknown): value is Json =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const referenceForm = (value: Json): "$result" | "$text" | undefined =>
  "$result" in value ? "$result" : "$text" in value ? "$text" : undefined;

/** A reference object found in a call's arguments, at `path`. */
export interface FoundReference {
  readonly path: string;
  readonly reference: Json;
}

/**
 * Each reference object in `value`, at any depth: `{"$result": <call id>, "pointer": <JSON
 * pointer>}` takes a value from that call's `structuredContent`; `{"$text": <call id>, "match":
 * <regular expression>}` takes capture group 1 of the expression's first match in that call's text
 * blocks, joined in order with a newline. A value a service mints per project (a site address with
 * the project's roster id, an instance key, a row id) differs between runs, so a hand-written call
 * that names one an earlier call returned takes it by reference.
 */
export function referencesIn(
  value: unknown,
  path = "arguments",
  found: FoundReference[] = [],
): FoundReference[] {
  if (Array.isArray(value))
    value.forEach((item, index) => referencesIn(item, `${path}[${String(index)}]`, found));
  else if (isRecord(value)) {
    if (referenceForm(value) !== undefined) found.push({ path, reference: value });
    else
      for (const [key, item] of Object.entries(value)) referencesIn(item, `${path}.${key}`, found);
  }
  return found;
}

/** The value at a JSON pointer (RFC 6901) in `root`, or a throw naming the reference. */
function atPointer(root: unknown, pointer: string, what: string): unknown {
  let value = root;
  for (const token of pointer.split("/").slice(1)) {
    const key = token.replaceAll("~1", "/").replaceAll("~0", "~");
    if (value === null || typeof value !== "object" || !Object.hasOwn(value, key))
      throw new Error(`${what}: ${pointer} names nothing in that result`);
    value = (value as Json)[key];
  }
  return value;
}

/** The earlier results a reference reads, each by scenario call id. */
export interface ReferenceSources {
  readonly structured: ReadonlyMap<string, unknown>;
  readonly texts: ReadonlyMap<string, string>;
}

/**
 * `value` with each reference replaced from an earlier call: `structured` holds each sent call's
 * `structuredContent` and `texts` its text blocks joined, both by call id. A reference that finds
 * nothing throws, so the call is never sent.
 */
export function resolveReferences(
  value: unknown,
  sources: ReferenceSources,
  what: string,
): unknown {
  if (Array.isArray(value)) return value.map((item) => resolveReferences(item, sources, what));
  if (!isRecord(value)) return value;
  if ("$result" in value) {
    const id = String(value.$result);
    return atPointer(sources.structured.get(id), String(value.pointer), `${what} ${id}`);
  }
  if ("$text" in value) {
    const id = String(value.$text);
    const match = String(value.match);
    const found = new RegExp(match, MATCH_FLAGS).exec(sources.texts.get(id) ?? "");
    if (found?.[1] === undefined)
      throw new Error(`${what} ${id}: ${match} matches nothing in its text`);
    return found[1];
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, resolveReferences(item, sources, what)]),
  );
}

/** The scenario value, checked: returns it, or throws naming its first fault. */
export function checkScenario(scenario: unknown): Scenario {
  const fail = (path: string, reason: string): never => {
    throw new Error(path === "" ? `scenario: ${reason}` : `scenario: ${path} ${reason}`);
  };
  const only = (value: unknown, fields: readonly string[], path: string, what: string): Json => {
    if (!isRecord(value)) return fail(path, "must be an object");
    for (const key of Object.keys(value))
      if (!fields.includes(key)) fail(path === "" ? key : `${path}.${key}`, `is not ${what} field`);
    return value;
  };
  const textList = (value: unknown, path: string, what: string) => {
    if (!Array.isArray(value) || value.some((item) => typeof item !== "string"))
      fail(path, `must be a list of ${what}`);
  };
  const list = (value: unknown, path: string, reason: string): readonly unknown[] =>
    Array.isArray(value) ? value : fail(path, reason);

  const root = only(scenario, SCENARIO_FIELDS, "", "a scenario");
  if ("replay" in root) {
    const replay = only(root.replay, REPLAY_FIELDS, "replay", "a replay");
    for (const key of REPLAY_FIELDS)
      if (!isText(replay[key])) fail(`replay.${key}`, "must be text");
  }
  if ("source" in root) {
    const source = only(root.source, SOURCE_FIELDS, "source", "a source");
    for (const [key, value] of Object.entries(source))
      if (typeof value !== "string") fail(`source.${key}`, "must be text");
  }

  const start = only(root.start, START_FIELDS, "start", "a start");
  if (!("files" in start) && !("starter" in start))
    fail("start", "must hold files, a starter or both");
  if ("starter" in start && !isText(start.starter)) fail("start.starter", "must name a starter");
  if ("files" in start) {
    const files = start.files;
    if (!isRecord(files) || Object.keys(files).length === 0)
      return fail("start.files", "must map at least one path to its text");
    for (const [path, text] of Object.entries(files)) {
      if (path.startsWith("/") || path.split("/").includes(".."))
        fail(`start.files[${JSON.stringify(path)}]`, "must be a path inside the project");
      if (typeof text !== "string")
        fail(`start.files[${JSON.stringify(path)}]`, "must be the file's text");
    }
  }
  for (const key of ["database", "sourceMode"])
    if (key in start && !isText(start[key])) fail(`start.${key}`, "must be a name");
  if ("envKeys" in start) textList(start.envKeys, "start.envKeys", "`.env` key names");

  if ("nodes" in root) textList(root.nodes, "nodes", "declaration ids");

  const turns = list(root.turns, "turns", "must be a non-empty list");
  if (turns.length === 0) fail("turns", "must be a non-empty list");
  const ids = new Set<string>();
  const sent = new Set<string>();
  /** The sent calls of the messages before the one checked: a translation reads their results. */
  const earlier = new Set<string>();
  turns.forEach((entry, turnIndex) => {
    const turnAt = `turns[${String(turnIndex)}]`;
    const turn = only(entry, TURN_FIELDS, turnAt, "a turn");
    if ("kind" in turn && turn.kind !== "prompt" && turn.kind !== "continuation")
      fail(`${turnAt}.kind`, "must be prompt or continuation");
    if (!isText(turn.prompt)) fail(`${turnAt}.prompt`, "must be the prompt's text");
    if ("route" in turn && !isText(turn.route)) fail(`${turnAt}.route`, "must be a route path");
    if (turn.kind === "continuation") {
      if (turnIndex === 0) fail(`${turnAt}.kind`, "must not be continuation on the first turn");
      if ("route" in turn) fail(`${turnAt}.route`, "is not taken by a continuation turn");
      const fault = continuationDetailsFault(turn.details);
      if (fault !== undefined) fail(`${turnAt}.details`, fault);
      const before = turns[turnIndex - 1];
      if (isRecord(before) && before.stopped === true)
        fail(`${turnAt}.kind`, "must not follow a stopped turn");
    } else if ("details" in turn) fail(`${turnAt}.details`, "is taken only by a continuation turn");
    if ("stopped" in turn && turn.stopped !== true) fail(`${turnAt}.stopped`, "must be true");
    const messages = list(turn.messages, `${turnAt}.messages`, "must be a non-empty list");
    if (messages.length === 0) fail(`${turnAt}.messages`, "must be a non-empty list");
    messages.forEach((value, messageIndex) => {
      const messageAt = `${turnAt}.messages[${String(messageIndex)}]`;
      const message = only(value, MESSAGE_FIELDS, messageAt, "a message");
      if ("ms" in message && !(typeof message.ms === "number" && message.ms >= 0))
        fail(`${messageAt}.ms`, "must be a duration in milliseconds");
      for (const key of ["text", "reasoning"])
        if (key in message && typeof message[key] !== "string")
          fail(`${messageAt}.${key}`, "must be text");
      const calls =
        "calls" in message ? list(message.calls, `${messageAt}.calls`, "must be a list") : [];
      calls.forEach((item, callIndex) => {
        const at = `${messageAt}.calls[${String(callIndex)}]`;
        const call = only(item, CALL_FIELDS, at, "a call");
        if (!isText(call.id) || ids.has(call.id))
          return fail(`${at}.id`, "must be a unique non-empty string");
        ids.add(call.id);
        if (!isText(call.tool)) fail(`${at}.tool`, "must name a tool");
        if ("arguments" in call === "fixedBytes" in call)
          fail(at, "must hold exactly one of arguments and fixedBytes");
        if ("arguments" in call && !isRecord(call.arguments))
          fail(`${at}.arguments`, "must be an object");
        if (
          "fixedBytes" in call &&
          !(Number.isSafeInteger(call.fixedBytes) && Number(call.fixedBytes) >= 0)
        )
          fail(`${at}.fixedBytes`, "must be a byte count");
        for (const { path, reference } of referencesIn(call.arguments, `${at}.arguments`)) {
          const form = referenceForm(reference) ?? "$result";
          for (const key of Object.keys(reference))
            if (!REFERENCE_FORMS[form].includes(key))
              fail(`${path}.${key}`, "is not a reference field");
          if (!sent.has(String(reference[form])))
            fail(`${path}.${form}`, "must name an earlier sent call");
          if (form === "$result") {
            if (typeof reference.pointer !== "string" || !POINTER.test(reference.pointer))
              fail(`${path}.pointer`, "must be a JSON pointer");
          } else {
            let groups = -1;
            try {
              // An alternative that matches the empty string counts the expression's groups.
              groups =
                (new RegExp(`${String(reference.match)}|`, MATCH_FLAGS).exec("")?.length ?? 0) - 1;
            } catch {
              // Not an expression.
            }
            if (typeof reference.match !== "string" || groups < 1)
              fail(`${path}.match`, "must be a regular expression with a capture group");
          }
        }
        if ("arguments" in call) sent.add(call.id);
        if ("group" in call && !GROUPS.includes(String(call.group)))
          fail(`${at}.group`, `must be one of ${GROUPS.join(", ")}`);
        if ("answer" in call) checkAnswer(call, `${at}.answer`, fail);
        if ("result" in call) {
          const { result } = call;
          if (call.tool === ROWS_TOOL) {
            const data = isRecord(call.arguments) ? call.arguments.data : undefined;
            if (!isRowsResult(result) || (Array.isArray(data) && result.ids.length !== data.length))
              fail(`${at}.result`, "must be {ids}, one row id per row of its data");
          } else if (call.tool === ACT_TOOL) {
            if (!isActResult(result))
              fail(`${at}.result`, "must be {steps}, the recorded step results");
          } else if (!PHOTO_TOOLS.has(String(call.tool)))
            fail(
              `${at}.result`,
              "is taken only by photo_search, photo_use, data_create and app_act",
            );
          else if (!isPhotoResult(result))
            fail(`${at}.result`, "must hold an ok or refused outcome, photos and diagnostics");
        }
        if ("translate" in call) {
          const entries = list(call.translate, `${at}.translate`, "must be a non-empty list");
          if (entries.length === 0) fail(`${at}.translate`, "must be a non-empty list");
          entries.forEach((value, index) => {
            const entryAt = `${at}.translate[${String(index)}]`;
            const row = only(value, TRANSLATE_FIELDS, entryAt, "a translate");
            if (
              typeof row.path !== "string" ||
              typeof argumentAt(call.arguments, row.path) !== "string"
            )
              fail(`${entryAt}.path`, "must name a text value of the call's arguments");
            if (!earlier.has(String(row.from)))
              fail(`${entryAt}.from`, "must name a sent call of an earlier message");
            if (typeof row.at !== "string" || !POINTER.test(row.at))
              fail(`${entryAt}.at`, "must be a JSON pointer");
          });
        }
        if ("recorded" in call) {
          const recorded = only(call.recorded, RECORDED_FIELDS, `${at}.recorded`, "a recorded");
          if ("status" in recorded && !isText(recorded.status))
            fail(`${at}.recorded.status`, "must be a status");
          if ("codes" in recorded)
            textList(recorded.codes, `${at}.recorded.codes`, "diagnostic codes");
          if ("rendered" in recorded) {
            const rendered = only(
              recorded.rendered,
              RENDERED_FIELDS,
              `${at}.recorded.rendered`,
              "a rendered",
            );
            if (!isText(rendered.outcome))
              fail(`${at}.recorded.rendered.outcome`, "must be an outcome");
            if ("reason" in rendered && !isText(rendered.reason))
              fail(`${at}.recorded.rendered.reason`, "must be a reason");
          }
        }
        return undefined;
      });
      for (const item of calls)
        if (isRecord(item) && "arguments" in item) earlier.add(String(item.id));
    });
  });

  if ("app" in root) {
    const anchors = appAnchors(root as unknown as Scenario);
    const invocations = new Set<string>();
    let place = 0;
    list(root.app, "app", "must be a list").forEach((value, index) => {
      const at = `app[${String(index)}]`;
      const write = only(value, APP_FIELDS, at, "an app write");
      for (const key of ["invocationId", "callableId", "version", "args", "meaning"])
        if (!isText(write[key])) fail(`${at}.${key}`, "must be text");
      if (invocations.has(String(write.invocationId))) fail(`${at}.invocationId`, "must be unique");
      invocations.add(String(write.invocationId));
      const anchor = String(write.after);
      const after = anchors.indexOf(anchor);
      // A call is a place only when sent: a fixedBytes call has no result the replay sees.
      if (after === -1 || (ids.has(anchor) && !sent.has(anchor)))
        fail(`${at}.after`, "must be start, t<N> or a sent call of the scenario");
      if (after < place) fail(`${at}.after`, "must not come before the write before it");
      place = after;
      const recorded = only(write.recorded, APP_RECORDED_FIELDS, `${at}.recorded`, "a recorded");
      if (!isText(recorded.terminalKind)) fail(`${at}.recorded.terminalKind`, "must be a kind");
      if ("code" in recorded && !isText(recorded.code))
        fail(`${at}.recorded.code`, "must be a code");
    });
  }

  if ("expect" in root) {
    const expect = list(root.expect, "expect", "must be a list");
    expect.forEach((entry, index) => {
      const at = `expect[${String(index)}]`;
      const [name, value] = isRecord(entry) ? (Object.entries(entry)[0] ?? []) : [entry, null];
      const known = `must be one of ${Object.keys(EXPECT_CHECKS).join(", ")}`;
      if (isRecord(entry) && Object.keys(entry).length !== 1) fail(at, "must hold one check");
      if (typeof name !== "string" || !Object.hasOwn(EXPECT_CHECKS, name)) return fail(at, known);
      const form = EXPECT_CHECKS[name];
      if (
        form === null || form === undefined
          ? value !== null
          : typeof value !== "string" || !form.test(value)
      )
        fail(
          at,
          form === null || form === undefined
            ? `is the bare name ${JSON.stringify(name)}`
            : `must give ${name} a value matching ${String(form)}`,
        );
      return undefined;
    });
  }
  return scenario as Scenario;
}

/**
 * Whether `value` is a `data_create` call's recorded ids: `{ids}`, each a non-empty string. The
 * host checks each id's form when the call's metadata brings it (`io.karst/replay-row-ids`).
 */
export const isRowsResult = (value: unknown): value is ScenarioRowsResult =>
  isRecord(value) &&
  Object.keys(value).length === 1 &&
  Array.isArray(value.ids) &&
  value.ids.length > 0 &&
  value.ids.every((id) => typeof id === "string" && id !== "");

/**
 * Whether `value` is an `app_act` call's recorded step results: `{steps}`, each a record with a
 * text `kind` and `outcome`. The host checks each exactly when the call's metadata brings them
 * (`io.karst/replay-step-outcomes`).
 */
export const isActResult = (value: unknown): value is ScenarioActResult =>
  isRecord(value) &&
  Object.keys(value).length === 1 &&
  Array.isArray(value.steps) &&
  value.steps.length > 0 &&
  value.steps.every(
    (step) => isRecord(step) && typeof step.kind === "string" && typeof step.outcome === "string",
  );

/** Whether `value` is a photo tool's `structuredContent`. */
export const isPhotoResult = (value: unknown): value is ScenarioPhotoResult =>
  isRecord(value) &&
  PHOTO_RESULT_OUTCOMES.includes(value.outcome) &&
  Array.isArray(value.photos) &&
  Array.isArray(value.diagnostics);

/**
 * Throws, through `fail`, unless `call.answer` is one of the forms its tool takes
 * (`ScenarioAnswer`); `ask_questions` answers match its `arguments.questions` in count and text.
 */
function checkAnswer(call: Json, at: string, fail: (path: string, reason: string) => never): void {
  const forms = ANSWER_FORMS[String(call.tool)];
  if (forms === undefined)
    return fail(
      at,
      "is taken only by ask_questions, await_program, source_edit, application_write, apply_patch, data_update and data_remove",
    );
  const answer = call.answer;
  const keys = isRecord(answer) ? Object.keys(answer) : [];
  const form = keys.find((key) => forms.includes(key));
  // A value's codec bytes go beside it: the one second key a form takes.
  const extra = form === "value" ? ["encoded"] : [];
  if (form === undefined || keys.some((key) => key !== form && !extra.includes(key)))
    return fail(at, `must be one of ${forms.map((key) => `{${key}}`).join(", ")}`);
  const given = (answer as Json)[form];
  if (["skipped", "cancelled", "confirm", "decline"].includes(form)) {
    if (given !== true) fail(`${at}.${form}`, "must be true");
    return;
  }
  if (form === "value") {
    const encoded = (answer as Json).encoded;
    if ("encoded" in (answer as Json) && !(isText(encoded) && encoded.startsWith(CODEC_VALUE)))
      fail(`${at}.encoded`, `must be codec bytes (${CODEC_VALUE}...)`);
    return;
  }
  if (form === "preview") return checkPreviewAnswer(given, `${at}.preview`, fail);
  const asked = isRecord(call.arguments) ? call.arguments.questions : undefined;
  if (!Array.isArray(given) || (Array.isArray(asked) && given.length !== asked.length))
    return fail(`${at}.answers`, "must hold one answer per question");
  given.forEach((item, index) => {
    const answerAt = `${at}.answers[${String(index)}]`;
    if (
      !isRecord(item) ||
      Object.keys(item).length !== ANSWERED_FIELDS.length ||
      !ANSWERED_FIELDS.every((key) => key in item)
    )
      return fail(answerAt, "must be {question, selected, custom}");
    const question = Array.isArray(asked)
      ? (asked[index] as Json | undefined)?.question
      : undefined;
    if (typeof item.question !== "string" || (question !== undefined && item.question !== question))
      fail(`${answerAt}.question`, "must be its question's text");
    if (!Array.isArray(item.selected) || item.selected.some((label) => typeof label !== "string"))
      fail(`${answerAt}.selected`, "must be a list of option labels");
    if (typeof item.custom !== "string") fail(`${answerAt}.custom`, "must be text");
    return undefined;
  });
}

/**
 * Throws, through `fail`, unless `preview` holds at least one of `consent` (a boolean), `choices`
 * (misfit id to choice) and `renames` (rename question id to answer), each choice and answer one
 * action with its field (`to` text, or a `set-value`'s `value`).
 */
function checkPreviewAnswer(
  preview: unknown,
  at: string,
  fail: (path: string, reason: string) => never,
): void {
  const keys = isRecord(preview) ? Object.keys(preview) : [];
  if (keys.length === 0 || keys.some((key) => !PREVIEW_FIELDS.includes(key)))
    return fail(at, "must hold consent, choices or renames, and nothing else");
  const answers = preview as Json;
  if ("consent" in answers && typeof answers.consent !== "boolean")
    fail(`${at}.consent`, "must be true or false");
  for (const [key, actions] of [
    ["choices", CHOICE_FIELDS],
    ["renames", RENAME_FIELDS],
  ] as const) {
    if (!(key in answers)) continue;
    const rows = answers[key];
    if (!isRecord(rows) || Object.keys(rows).length === 0)
      return fail(`${at}.${key}`, "must map ids to answers");
    for (const [id, row] of Object.entries(rows)) {
      const rowAt = `${at}.${key}[${JSON.stringify(id)}]`;
      const action = isRecord(row) ? row.action : undefined;
      const field =
        typeof action === "string" && Object.hasOwn(actions, action) ? actions[action] : undefined;
      if (field === undefined)
        return fail(`${rowAt}.action`, `must be one of ${Object.keys(actions).join(", ")}`);
      const given = row as Json;
      if (
        Object.keys(given).length !== (field === null ? 1 : 2) ||
        (field !== null && !(field in given)) ||
        (field === "to" && !isText(given.to))
      )
        fail(rowAt, field === null ? "must be {action}" : `must be {action, ${field}}`);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Unreplayable calls
// ---------------------------------------------------------------------------------------------

const isReference = (value: unknown): boolean =>
  isRecord(value) && ("$result" in value || "$text" in value || typeof value.ref === "number");
/**
 * An assembly id (`a:<key>`, `CATALOG_ASSEMBLY_ID_PATTERN_V1`); the other node ids (`decl:`,
 * `collection:`, `route:`, `area:`, `app`) are stable.
 */
const isAssemblyId = (value: unknown): boolean =>
  typeof value === "string" && /^a:[a-z0-9]+$/u.test(value);

type MintedPath = string | readonly [string, (value: unknown) => boolean];

const MILESTONE: readonly MintedPath[] = ["metadata.milestoneId"];
const HISTORY_TARGET: readonly MintedPath[] = ["target.selector", "target.milestoneId"];

/**
 * The minted argument paths of each tool, read from its input schema (`agent-protocol-core.ts`,
 * `source-target-tools.ts`, `application-projection-contract.schemas.ts`, the program contracts);
 * `*` applies to every tool. `[]` steps into each item of a list; a `[path, test]` pair counts the
 * value only when `test` holds. Not minted: `operationId` (the agent's own retry key), history
 * `expectedVersion` counters, paths, declaration ids, collection names.
 */
const MINTED: Readonly<Record<string, readonly MintedPath[]>> = Object.freeze({
  "*": ["target.programId"],
  application_write: [
    "base",
    "operations[].id",
    ["operations[].node", isAssemblyId],
    "confirmation.assessmentId",
    "metadata.milestoneId",
  ],
  set_program_attachment: ["base"],
  application_read: ["cursor", ["node", isAssemblyId]],
  source_read: ["cursor"],
  source_list: ["cursor"],
  source_search: ["cursor"],
  template_instance_read: ["id"],
  assembly_read: ["id"],
  accept_draft: ["confirmation.assessmentId", "metadata.milestoneId"],
  source_edit: MILESTONE,
  apply_patch: MILESTONE,
  reprint: MILESTONE,
  read_history: ["query.selector", "query.milestoneId", "query.cursor"],
  view_revision: HISTORY_TARGET,
  restore_revision: [...HISTORY_TARGET, "metadata.milestoneId", "confirmation.assessmentId"],
  update_history: [
    "operation.selector",
    "operation.target",
    "operation.milestoneId",
    "operation.metadata.milestoneId",
  ],
  await_program: ["programId"],
  save_program: ["programId", "expectedHead"],
  restore_program: ["programId", "revisionId", "expectedHead"],
  read_programs: ["query.programId", "query.revisionId"],
  attach_program: ["programId", "expectedSelectionId", "expectedRevisionId", "revisionId"],
  read_page_context: ["snapshotId"],
  app_act: ["snapshotId"],
  cleanup_database: ["cleanupId"],
});

/** A roster id, `b3:<32 hex>:`, begins a whole site handle or a write's `base`. */
const ROSTER_ID = /b3:[0-9a-f]{32}:/u;

/** Each `[path, value]` at `path` (dotted, with `[]` for each list item) in `value`. */
function valuesAt(value: unknown, path: string, prefix = "arguments"): [string, unknown][] {
  const [head = "", ...rest] = path.split(".");
  const each = head.endsWith("[]");
  const key = each ? head.slice(0, -2) : head;
  if (!isRecord(value) || !Object.hasOwn(value, key)) return [];
  const here = `${prefix}.${key}`;
  const found = value[key];
  const items: [string, unknown][] = each
    ? Array.isArray(found)
      ? found.map((item, index): [string, unknown] => [`${here}[${String(index)}]`, item])
      : []
    : [[here, found]];
  return rest.length === 0
    ? items
    : items.flatMap(([itemPath, item]) => valuesAt(item, rest.join("."), itemPath));
}

/** Whether `value` holds a literal string or number outside every reference. */
function literal(value: unknown): boolean {
  if (isReference(value)) return false;
  if (Array.isArray(value)) return value.some(literal);
  if (isRecord(value)) return Object.values(value).some(literal);
  return typeof value === "string" || typeof value === "number";
}

/** The path of each string outside every reference in `value` that holds a roster id. */
function rosterStrings(value: unknown, path: string, found: string[] = []): string[] {
  if (typeof value === "string" && ROSTER_ID.test(value)) found.push(path);
  else if (Array.isArray(value))
    value.forEach((item, index) => rosterStrings(item, `${path}[${String(index)}]`, found));
  else if (isRecord(value) && !isReference(value))
    for (const [key, item] of Object.entries(value)) rosterStrings(item, `${path}.${key}`, found);
  return found;
}

/**
 * Each `{path, reason}` of the call's arguments a service minted per project: the tool's entries
 * of `MINTED` and those of `*` that hold a literal value, and every string that holds a roster id,
 * less the paths `translate` takes from an earlier result. Empty when the call replays as
 * recorded. Row ids copied into a data tool's `where` or `data` are minted too but cannot be told
 * from authored values, so they are not reported: a replay writes the recorded ones (R4).
 */
export function unreplayable(
  tool: string,
  args: unknown,
  translate: readonly ScenarioTranslation[] = [],
): { readonly path: string; readonly reason: string }[] {
  const found = new Map<string, string>();
  for (const entry of [...(MINTED["*"] ?? []), ...(MINTED[tool] ?? [])]) {
    const [path, test] = typeof entry === "string" ? [entry, undefined] : entry;
    for (const [where, value] of valuesAt(args, path))
      if (literal(value) && (test === undefined || test(value)))
        found.set(where, "a value the service minted for its project");
  }
  for (const where of rosterStrings(args, "arguments"))
    if (!found.has(where)) found.set(where, "a handle naming the project's roster id");
  for (const { path } of translate) found.delete(path);
  return [...found].map(([path, reason]) => ({ path, reason }));
}

// ---------------------------------------------------------------------------------------------
// Minted values taken from the replay's own results
// ---------------------------------------------------------------------------------------------

/** The keys of an argument path (`arguments.operations[0].id`), or undefined for another text. */
function pathKeys(path: string): (string | number)[] | undefined {
  if (!path.startsWith("arguments")) return undefined;
  const step = /\.([^.[\]]+)|\[(\d+)\]/uy;
  step.lastIndex = "arguments".length;
  const keys: (string | number)[] = [];
  while (step.lastIndex < path.length) {
    const found = step.exec(path);
    if (found === null) return undefined;
    keys.push(found[1] ?? Number(found[2]));
  }
  return keys.length === 0 ? undefined : keys;
}

/** The value at argument path `path` of `args`, or undefined. */
function argumentAt(args: unknown, path: string): unknown {
  const keys = pathKeys(path);
  if (keys === undefined) return undefined;
  let value = args;
  for (const key of keys) {
    if (value === null || typeof value !== "object" || !Object.hasOwn(value, key)) return undefined;
    value = (value as Readonly<Record<string | number, unknown>>)[key];
  }
  return value;
}

/**
 * A result's text as the model reads it (Pi's `function_call_output`: its text blocks joined with
 * a newline), its first line read as JSON: a tool's JSON result is one line, and a text block
 * after it (a template list, an element block) starts on the next. Undefined when that line is not
 * JSON.
 */
export function resultJson(text: string): unknown {
  try {
    return JSON.parse(text.split("\n", 1)[0] ?? "") as unknown;
  } catch {
    return undefined;
  }
}

/** The JSON pointer of the first string in `value`, in document order, for which `test` holds. */
function pointerTo(value: unknown, test: (text: string) => boolean, at = ""): string | undefined {
  if (typeof value === "string") return test(value) ? at : undefined;
  if (value === null || typeof value !== "object") return undefined;
  for (const [key, item] of Object.entries(value)) {
    const found = pointerTo(item, test, `${at}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The distinct roster ids `text` holds, in order. */
const rosterIdsIn = (text: string): string[] => [
  ...new Set(text.match(new RegExp(ROSTER_ID.source, "gu")) ?? []),
];

/** An earlier call's id and its result's text as the model read it (`resultJson`). */
export interface EarlierResult {
  readonly id: string;
  readonly text: string;
}

/**
 * The call's `translate` entries (README, Extract): for each minted value `unreplayable` names,
 * the latest of `earlier` (the calls of earlier messages, in call order) whose result's JSON
 * (`resultJson`) holds it, and its first place there. A value holding a roster id is found by that
 * roster id inside any string, any other text by an equal string. `missed` lists the paths no
 * earlier result returned, those whose value is not text (an object, a number), and a text holding
 * two distinct roster ids, each of which would need its own source.
 */
export function translationsOf(
  tool: string,
  args: unknown,
  earlier: readonly EarlierResult[],
): { readonly translate: ScenarioTranslation[]; readonly missed: string[] } {
  const translate: ScenarioTranslation[] = [];
  const missed: string[] = [];
  const latestFirst = earlier.map(({ id, text }) => ({ id, json: resultJson(text) })).reverse();
  for (const { path } of unreplayable(tool, args)) {
    const value = argumentAt(args, path);
    if (typeof value !== "string") {
      missed.push(path);
      continue;
    }
    const rosters = rosterIdsIn(value);
    if (rosters.length > 1) {
      missed.push(path);
      continue;
    }
    const roster = rosters[0];
    const test =
      roster === undefined
        ? (text: string) => text === value
        : (text: string) => text.includes(roster);
    const found = latestFirst
      .map(({ id, json }) => ({ id, at: pointerTo(json, test) }))
      .find(({ at }) => at !== undefined);
    if (found?.at === undefined) missed.push(path);
    else translate.push({ path, from: found.id, at: found.at });
  }
  return { translate, missed };
}

/**
 * `args` with each `translate` entry's value taken from the replay's own result of its `from`
 * (`texts`: each served call's output text, by scenario call id) at `at`: the whole string, or for
 * a value holding a roster id each place of that roster id. `untranslated` lists the paths whose
 * result is missing or holds no such value there (the call failed or answered differently), or
 * whose value holds two distinct roster ids: they keep the recorded value, which the service
 * refuses as any foreign id, a divergence.
 */
export function translatedArguments(
  args: Json,
  translate: readonly ScenarioTranslation[],
  texts: ReadonlyMap<string, string>,
): { readonly arguments: Json; readonly untranslated: string[] } {
  if (translate.length === 0) return { arguments: args, untranslated: [] };
  const copy = structuredClone(args) as Record<string, unknown>;
  const untranslated: string[] = [];
  for (const { path, from, at } of translate) {
    const text = texts.get(from);
    let replayed: unknown;
    try {
      replayed = text === undefined ? undefined : atPointer(resultJson(text), at, from);
    } catch {
      replayed = undefined;
    }
    const recorded = argumentAt(copy, path);
    const rosters = typeof recorded === "string" ? rosterIdsIn(recorded) : [];
    const own = typeof replayed === "string" ? ROSTER_ID.exec(replayed)?.[0] : undefined;
    const value =
      typeof recorded !== "string" || typeof replayed !== "string" || rosters.length > 1
        ? undefined
        : rosters.length === 0
          ? replayed
          : own === undefined
            ? undefined
            : recorded.replaceAll(rosters[0]!, own);
    const keys = pathKeys(path)!;
    if (value === undefined) {
      untranslated.push(path);
      continue;
    }
    let holder = copy as Record<string | number, unknown>;
    for (const key of keys.slice(0, -1)) holder = holder[key] as Record<string | number, unknown>;
    holder[keys.at(-1)!] = value;
  }
  return { arguments: copy, untranslated };
}

// ---------------------------------------------------------------------------------------------
// Calls that wait for the person
// ---------------------------------------------------------------------------------------------

const ASKS = new Set(["ask_questions", "await_program"]);
const SAVES = new Set(["source_edit", "application_write", "apply_patch"]);
const ROW_HOLDS = new Set(["data_update", "data_remove"]);
/** The note on a streamed save's result that records what the person answered during its preview. */
export const PREVIEW_NOTE = "KST_PREVIEW_ANSWERS_AT_SAVE";
/**
 * A row request's recorded outcomes that only a hold reaches in a conversation: `declined` (the
 * person declined, by button or typed reply), and `confirmation-required` or `unknown`, a hold that
 * never settled.
 */
const ROW_HELD = new Set(["declined", "confirmation-required", "unknown"]);

/**
 * What `call` waits for the person on, or undefined: a question it opened (`ask_questions`,
 * `await_program`, unless refused or a tool error), its save's preview question (a recorded
 * `PREVIEW_NOTE`), a row confirmation (`data_update`, `data_remove` with an outcome only a hold
 * reaches), or the recorded answer it carries. A confirmed row hold records `completed`, as a row
 * request that held nothing does, so `recorded` cannot tell it: only its `answer` or a replay
 * (whose hold then finds no answer and stops) shows it.
 */
export function heldOn(call: ScenarioCall): string | undefined {
  const status = call.recorded?.status;
  if (ASKS.has(call.tool) && status !== "refused" && status !== "error") return "a question";
  if (SAVES.has(call.tool) && call.recorded?.codes?.includes(PREVIEW_NOTE) === true)
    return "its preview's question";
  if (ROW_HOLDS.has(call.tool) && status !== undefined && ROW_HELD.has(status))
    return "a row confirmation";
  if (call.answer !== undefined) return "a recorded answer";
  return undefined;
}

/**
 * Why no replay can answer `call`, or undefined (D9, D16): a held call (`heldOn`) with no `answer`,
 * a result the person gave by typing (`replied`), an `await_program` that sends a `programId`
 * the service minted, or a photo call with no recorded `result`. `extract --curated` and karstbox's build refuse a scenario with one.
 */
export function heldCallFault(call: ScenarioCall): string | undefined {
  const named = `${call.id} ${call.tool}`;
  if (PHOTO_TOOLS.has(call.tool) && call.result === undefined)
    return `${named} holds no recorded result, and a replay searches no photos`;
  if (call.recorded?.status === "replied")
    return `${named} was answered by a typed message (replied), which no replay gives`;
  if (call.tool === "await_program" && unreplayable(call.tool, call.arguments).length > 0)
    return `${named} sends a programId the service minted, so no replay opens its form`;
  const held = heldOn(call);
  if (held === undefined || call.answer !== undefined) return undefined;
  return `${named} waits for the person (${held}) and holds no answer (recorded ${call.recorded?.status ?? "none"})`;
}

/**
 * The paths, sorted, at which a start's `files` differ from its starter's own (`own`, path to text):
 * empty for a bare starter start (`tools/replay/README.md`, Curated).
 */
export function starterDiffering(
  files: Readonly<Record<string, string>>,
  own: Readonly<Record<string, string>>,
): string[] {
  return [...new Set([...Object.keys(files), ...Object.keys(own)])]
    .sort()
    .filter((path) => files[path] !== own[path]);
}

// ---------------------------------------------------------------------------------------------
// The served plan and placement
// ---------------------------------------------------------------------------------------------

/**
 * The first line of the automatic continuation note Karst sends (`plan-continuation.ts`): a `user`
 * item that starts with it and holds no scripted turn's text is an unscripted continuation.
 */
export const CONTINUATION_HEADER = "Automatic continuation; the person did not write this message.";
/**
 * The one-line answer to a request the scenario holds no message for, and to every request once
 * the run stopped. Neither matches Pi's retry pattern (`pi-ai/dist/utils/retry.js`).
 */
export const UNSCRIPTED_TEXT = "Replay: the scenario holds no message for this request.";
export const STOPPED_TEXT = "Replay: the run stopped before this request.";
/** The error code of an answer that fails at a stop during a held call (D25). */
export const REPLAY_STOPPED_CODE = "replay_stopped";
/** The model the replay provider serves unless its caller names another. */
export const REPLAY_MODEL = "replay";
/**
 * The reading rate of reasoning and text at speed 1 (D14), in characters a second: they stream
 * at this rate times the speed, independent of the message's `ms`.
 */
export const TEXT_CHARS_PER_SECOND = 100;
/** Characters per delta, for arguments and text alike, unless the replay names another. */
export const DEFAULT_CHUNK_BYTES = 4;

const encoder = new TextEncoder();
const utf8Bytes = (text: string): number => encoder.encode(text).length;

/** Where `text` is cut into deltas of about `chunkBytes` characters, as `live-edit.mjs` cuts. */
export function deltasOf(text: string, chunkBytes: number): string[] {
  const count = Math.min(text.length, Math.ceil(text.length / chunkBytes));
  const bounds = [0];
  for (let index = 1; index < count; index++) {
    let bound = Math.floor((index * text.length) / count);
    // A delta never ends between the two halves of a surrogate pair.
    const unit = text.charCodeAt(bound - 1);
    if (unit >= 0xd800 && unit <= 0xdbff) bound += 1;
    if (bound > (bounds.at(-1) ?? 0) && bound < text.length) bounds.push(bound);
  }
  bounds.push(text.length);
  return bounds.slice(1).map((end, index) => text.slice(bounds[index], end));
}

/**
 * The wait before each argument delta of a message (D3): `intervalMs` when given; else the
 * message's `ms` spread evenly over `texts`, the argument texts it streams, so a delta of `n` bytes
 * waits `ms × n / bytes / speed`; 0 when the message has no `ms` or nothing to stream.
 */
export function paceOf(
  ms: number | undefined,
  texts: readonly string[],
  intervalMs?: number,
  speed = 1,
): (delta: string) => number {
  if (intervalMs !== undefined) return () => intervalMs;
  const bytes = texts.reduce((sum, text) => sum + utf8Bytes(text), 0);
  const perByte = ms === undefined || bytes === 0 ? 0 : ms / bytes / speed;
  return (delta) => perByte * utf8Bytes(delta);
}

/**
 * The ids the provider gives the call at 1-based `turn`, `message` (its place among the turn's
 * messages) and `index` (its place among the message's calls). Pi echoes `callId` as the tool
 * result's `call_id` and keeps `callId|itemId` as the call's id in its conversation file.
 */
export function scriptedCallIds(
  turn: number,
  message: number,
  index: number,
): { readonly callId: string; readonly itemId: string } {
  const tail = `t${String(turn)}_m${String(message)}_c${String(index)}`;
  return { callId: `call_${tail}`, itemId: `fc_${tail}` };
}

/**
 * Why each call of `scenario` cannot be served through Pi: a `fixedBytes` call (a measuring
 * scenario's stand-in for a call that was not recorded) has no arguments to stream; a `$result`
 * reference reads a `structuredContent` the model's input does not carry, so only the `agent`
 * driver resolves it; a `$text` reference is resolved from the request's outputs, so it cannot name
 * a call of its own message, which has no output yet, or a dropped call. Each `{id, reason}`; empty
 * when every call can be served. A call in `dropped` (ids) is never served, so it is never refused.
 */
export function unservable(
  scenario: Scenario,
  dropped: ReadonlySet<string> = new Set(),
): { readonly id: string; readonly reason: string }[] {
  const found: { id: string; reason: string }[] = [];
  for (const turn of scenario.turns)
    for (const message of turn.messages) {
      const siblings = new Set((message.calls ?? []).map((call) => call.id));
      for (const call of message.calls ?? []) {
        if (dropped.has(call.id)) continue;
        if (call.arguments === undefined) found.push({ id: call.id, reason: "a fixedBytes call" });
        else
          for (const { path, reference } of referencesIn(call.arguments)) {
            const named = String(reference.$text);
            if ("$result" in reference)
              found.push({ id: call.id, reason: `a $result reference at ${path}` });
            else if (siblings.has(named))
              found.push({
                id: call.id,
                reason: `a $text reference at ${path} to a call of the same message`,
              });
            else if (dropped.has(named))
              found.push({ id: call.id, reason: `a $text reference at ${path} to a dropped call` });
          }
      }
    }
  return found;
}

export interface ServedCall {
  readonly id: string;
  readonly tool: string;
  /** As recorded; the answer resolves its references and `translate` against the request. */
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly translate?: readonly ScenarioTranslation[];
  readonly callId: string;
  readonly itemId: string;
}

export interface ServedMessage {
  /** Its 1-based place among the turn's messages. */
  readonly index: number;
  /** The count of the turn's served calls before it. */
  readonly start: number;
  readonly ms?: number;
  readonly text?: string;
  readonly reasoning?: string;
  readonly calls: readonly ServedCall[];
}

export interface ServePlan {
  readonly turns: readonly {
    readonly prompt: string;
    readonly continuation: boolean;
    readonly stopped: boolean;
    readonly messages: readonly ServedMessage[];
  }[];
  readonly omitted: readonly {
    readonly id: string;
    readonly turn: number;
    readonly message: number;
    readonly paths: readonly string[];
  }[];
  readonly dropped: readonly {
    readonly id: string;
    readonly turn: number;
    readonly message: number;
  }[];
}

/**
 * What the provider serves, per turn: `{prompt, continuation, stopped, messages}`, each message `{index, start, ms?,
 * text?, reasoning?, calls}`: `index` is its 1-based place among the turn's messages, `start` the
 * count of the turn's served calls before it (the `function_call_output` items a request for it
 * carries), and each call is `{id, tool, arguments, callId, itemId}`. A call `unreplayable` flags is
 * left out of its message and listed in `omitted` as `{id, turn, message, paths}`; a call whose
 * id is in `dropped` (a control run's `--drop`) is left out and listed in `dropped` as `{id, turn,
 * message}`. A message left with no call is not served: the next served message takes its place,
 * so a position stays the count of served calls before it.
 */
export function servePlan(scenario: Scenario, dropped: ReadonlySet<string> = new Set()): ServePlan {
  const omitted: { id: string; turn: number; message: number; paths: string[] }[] = [];
  const left: { id: string; turn: number; message: number }[] = [];
  const turns = scenario.turns.map((turn, turnIndex) => {
    const messages: ServedMessage[] = [];
    let start = 0;
    turn.messages.forEach((message, messageIndex) => {
      const calls: ServedCall[] = [];
      (message.calls ?? []).forEach((call, callIndex) => {
        if (dropped.has(call.id)) {
          left.push({ id: call.id, turn: turnIndex + 1, message: messageIndex + 1 });
          return;
        }
        const minted = unreplayable(call.tool, call.arguments, call.translate);
        if (minted.length > 0) {
          omitted.push({
            id: call.id,
            turn: turnIndex + 1,
            message: messageIndex + 1,
            paths: minted.map(({ path }) => path),
          });
          return;
        }
        calls.push({
          id: call.id,
          tool: call.tool,
          arguments: call.arguments ?? {},
          ...(call.translate === undefined ? {} : { translate: call.translate }),
          ...scriptedCallIds(turnIndex + 1, messageIndex + 1, callIndex + 1),
        });
      });
      if (calls.length === 0 && (message.calls ?? []).length > 0) return;
      messages.push({
        index: messageIndex + 1,
        start,
        ...(message.ms === undefined ? {} : { ms: message.ms }),
        ...(message.text === undefined ? {} : { text: message.text }),
        ...(message.reasoning === undefined ? {} : { reasoning: message.reasoning }),
        calls,
      });
      start += calls.length;
    });
    return {
      prompt: turn.prompt,
      continuation: turn.kind === "continuation",
      stopped: turn.stopped === true,
      messages,
    };
  });
  return { turns, omitted, dropped: left };
}

/** The text of a `role: "user"` input item: its string content or its parts' texts. */
function itemText(item: Json): string {
  const { content } = item;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part: unknown) => (isRecord(part) && typeof part.text === "string" ? part.text : ""))
    .join("");
}

/**
 * The text each served call's `function_call_output` in `items` carries, by scenario call id: Pi
 * sends a result's text blocks joined with a newline (`convertToolResultOutput`, pi-ai), the text a
 * `$text` reference reads.
 */
function outputTexts(plan: ServePlan, items: readonly unknown[]): Map<string, string> {
  const ids = new Map(
    plan.turns.flatMap((turn) =>
      turn.messages.flatMap((message) =>
        message.calls.map((call): [string, string] => [call.callId, call.id]),
      ),
    ),
  );
  const texts = new Map<string, string>();
  for (const item of items) {
    if (!isRecord(item) || item.type !== "function_call_output") continue;
    const id = ids.get(String(item.call_id));
    if (id !== undefined)
      texts.set(
        id,
        typeof item.output === "string" ? item.output : itemText({ content: item.output }),
      );
  }
  return texts;
}

export type PlacementKind =
  | "scripted"
  | "continuation"
  | "foreign"
  | "past-end"
  | "stop"
  | "unplaced";

/** Where a request's input history places it (`placeRequest`). */
export interface Placement {
  readonly kind: PlacementKind;
  readonly turn?: number;
  readonly position?: number;
  readonly message?: number;
  readonly foreign?: number;
  readonly mismatch?: readonly string[];
}

/**
 * Where a request's input history places it in `plan` (`servePlan`), never by a request counter:
 *
 * - `turn`: how many of the scenario's turns the `user` items hold, in order: a `user` item is turn
 *   k's only when it holds turn k's `prompt` text (a continuation turn's: its recorded note, which
 *   the replay sends). Any other item that starts with `CONTINUATION_HEADER` is an unscripted
 *   continuation; any other `user` item is foreign (Pi turns a Karst custom message, such as a
 *   generation diagnostic, into one), counted in `foreign`.
 *   `position`: the `function_call_output` items after the turn's prompt item, foreign items
 *   between them or not.
 * - `kind`: `scripted`, with `message` the served message's `index`, when a message starts at
 *   `position`; `continuation` when the last `user` item is one; `foreign` when it is foreign and
 *   no `function_call_output` follows it (the request answers that item); `past-end` when
 *   `position` reaches the turn's served calls with no message left (`stop` when the turn is
 *   `stopped`: the person stopped it there); `unplaced` with no prompt, or
 *   with `position` inside a message.
 * - `mismatch`: outputs whose `call_id`s are not the ones issued for the calls before `position`.
 *   A mismatched request is still placed and answered.
 */
export function placeRequest(plan: ServePlan, items: readonly unknown[]): Placement {
  let turn = 0;
  let promptAt = -1;
  let last: "prompt" | "continuation" | "foreign" | undefined;
  let lastAt = -1;
  let foreign = 0;
  items.forEach((item, index) => {
    if (!isRecord(item) || item.role !== "user") return;
    lastAt = index;
    const text = itemText(item);
    const next = plan.turns[turn];
    if (next !== undefined && text.includes(next.prompt)) {
      turn += 1;
      promptAt = index;
      last = "prompt";
    } else if (text.startsWith(CONTINUATION_HEADER)) last = "continuation";
    else {
      foreign += 1;
      last = "foreign";
    }
  });
  const isOutput = (item: unknown) => isRecord(item) && item.type === "function_call_output";
  const noted = foreign === 0 ? {} : { foreign };
  const scripted = plan.turns[turn - 1];
  if (scripted === undefined)
    return { kind: "unplaced", ...noted, mismatch: ["the input holds no prompt of the scenario"] };
  // A foreign item the model went on calling after belongs to the prompt's turn.
  if (last === "foreign" && items.slice(lastAt + 1).some(isOutput)) last = "prompt";
  if (last !== "prompt") return { kind: last ?? "unplaced", turn, ...noted };
  const outputs = items.slice(promptAt + 1).filter(isOutput) as Json[];
  const position = outputs.length;
  const issued = scripted.messages.flatMap((message) => message.calls.map((call) => call.callId));
  const echoed = outputs.map((output) => String(output.call_id));
  const mismatch = echoed.some((id, index) => id !== issued[index])
    ? [
        `the outputs carry ${JSON.stringify(echoed)} where ${JSON.stringify(issued.slice(0, position))} were issued`,
      ]
    : [];
  const placed = { turn, position, ...noted, ...(mismatch.length === 0 ? {} : { mismatch }) };
  const message = scripted.messages.find((candidate) => candidate.start === position);
  if (message !== undefined) return { kind: "scripted", message: message.index, ...placed };
  if (position >= issued.length) return { kind: scripted.stopped ? "stop" : "past-end", ...placed };
  return {
    kind: "unplaced",
    ...placed,
    mismatch: [...mismatch, `position ${String(position)} falls inside a message`],
  };
}

// ---------------------------------------------------------------------------------------------
// Responses events
// ---------------------------------------------------------------------------------------------

/** One Responses stream event; the transport frames it (`data: <json>`). */
export type ResponsesEvent = Readonly<Record<string, unknown>>;
/** Receives each event of one answer, in order. */
export type ResponsesSink = (event: ResponsesEvent) => void;

/** The `response` of `response.completed`, holding the answer's `output` items. */
export function terminalResponse(id: string, output: readonly unknown[]): ResponsesEvent {
  return {
    id,
    object: "response",
    created_at: 0,
    status: "completed",
    output,
    usage: {
      input_tokens: 1,
      output_tokens: 1,
      total_tokens: 2,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens_details: { reasoning_tokens: 0 },
    },
  };
}

export function reasoningItem(requestNumber: number | string, text: string): ResponsesEvent {
  return {
    id: `rs_${String(requestNumber)}`,
    type: "reasoning",
    summary: [{ type: "summary_text", text }],
  };
}

export function messageItem(
  id: string,
  phase: "commentary" | "final_answer",
  text: string,
): ResponsesEvent {
  return {
    id,
    type: "message",
    role: "assistant",
    status: "completed",
    phase,
    content: [{ type: "output_text", text, annotations: [], logprobs: [] }],
  };
}

export function functionCallItem(
  itemId: string,
  callId: string,
  name: string,
  argumentsJson: string,
): ResponsesEvent {
  return {
    type: "function_call",
    id: itemId,
    call_id: callId,
    name,
    arguments: argumentsJson,
    status: "completed",
  };
}

// ---------------------------------------------------------------------------------------------
// One request's answer
// ---------------------------------------------------------------------------------------------

/** The replay file (`.karst/state/replay.json`): a scenario and the options it is served with. */
export interface ReplayFile {
  readonly scenario: Scenario;
  readonly options?: {
    /** Call ids left out of what is served (`servePlan`), so later ids never shift. */
    readonly dropped?: readonly string[];
    /** A call id: its message is served only up to it, so no call after it runs. */
    readonly until?: string;
    /** Characters per delta (default `DEFAULT_CHUNK_BYTES`). */
    readonly chunkBytes?: number;
    /** A fixed wait before each argument delta, replacing the message's pace. */
    readonly intervalMs?: number;
    /** The speed when the control states none (default 1). */
    readonly speed?: number;
    /**
     * `stop` (default): a request carrying a result its control has not acknowledged waits, and
     * a stop answers it with `STOPPED_TEXT`; `continue`: no request waits (`replay-route.ts`).
     */
    readonly onDivergence?: "stop" | "continue";
    /** Call ids whose stream waits before its first event until the control releases it. */
    readonly holdBefore?: readonly string[];
  };
}

/** A served call's stream, as the request's log row holds it; times in epoch ms. */
export interface ReplayCallStream {
  readonly id: string;
  readonly callId: string;
  streamStartAt?: number;
  argumentsDoneAt?: number;
  aborted?: boolean;
}

/** The log row of one request: its placement and what was served, times in epoch ms. */
export interface ReplayRequestRow {
  readonly number: number;
  readonly at: number;
  kind?: PlacementKind | "unresolved";
  /**
   * Answered with `STOPPED_TEXT`: the run stopped before the request, or while one of its calls
   * was held (`callStart`). `kind` keeps the request's placement.
   */
  stopped?: boolean;
  turn?: number;
  position?: number;
  message?: number;
  foreign?: number;
  mismatch?: string[];
  /** An earlier request had the same place. */
  retry?: boolean;
  /**
   * `<call id> <path>` of each `translate` entry the request's outputs did not give: the call went
   * out with the recorded value (`translatedArguments`).
   */
  untranslated?: string[];
  calls?: ReplayCallStream[];
  /**
   * The client closed the stream before the answer's end: mid-reasoning, mid-text (the stop and
   * unscripted lines included) or before a call's arguments were done.
   */
  aborted?: boolean;
  finishedAt?: number;
  error?: string;
}

/** What a control hook learns of a served call. */
export interface ReplayCallEvent {
  readonly call: ServedCall;
  readonly request: ReplayRequestRow;
  readonly stream: ReplayCallStream;
}

/**
 * The caller's hold on the stream, read and awaited as each request is answered: one object for
 * the whole replay. Every hook may hold the stream as long as it likes.
 */
export interface ReplayControl {
  /** The speed now; divides every wait. Read before each delta, so a change applies at once. */
  speed?: number;
  /** Once set, every request is answered with `STOPPED_TEXT`, which ends Pi's turn. */
  stopped?: boolean;
  /** Awaited once a request is placed and before it is answered; it may set `stopped`. */
  placed?(row: ReplayRequestRow): Promise<void> | void;
  /**
   * Awaited before each delta of every item (reasoning, text, arguments): a pause holds here. True
   * when the replay closed during that hold: no later delta is sent, and the answer fails with
   * `STOPPED_TEXT` (the row `stopped`).
   */
  beforeDelta?(): Promise<boolean | void> | boolean | void;
  /**
   * Awaited before a call's first event. When it returns with `stopped` set, the call is not
   * streamed: the answer ends with `STOPPED_TEXT` after the items already sent.
   */
  callStart?(event: ReplayCallEvent): Promise<void> | void;
  /**
   * Awaited after a call's last delta and before its `function_call_arguments.done`; true when it
   * held the call (D25), or when a stop means the call must never finish (a previewed save stopped
   * before its hold began). Returning true with `stopped` set never finishes the call: the answer
   * fails with `STOPPED_TEXT`.
   */
  argumentsDone?(event: ReplayCallEvent): Promise<boolean | void> | boolean | void;
}

/** A replay file's provider: its plan, and the answer to one request. */
export interface ReplayResponder {
  readonly plan: ServePlan;
  /**
   * Answers one Responses request body (`requestJson`), writing its events to `sink`: placed by its
   * input history (`placeRequest`) and answered with that recorded message, else with
   * `UNSCRIPTED_TEXT` (after a stop, `STOPPED_TEXT`); never with an error. Appends its row to
   * `log`, whose earlier rows tell a retry, and returns it once answered. `signal` aborts when the
   * client has gone: no later delta is sent and the row reads `aborted`.
   */
  answer(
    requestJson: string,
    sink: ResponsesSink,
    control: ReplayControl,
    log: ReplayRequestRow[],
    signal?: AbortSignal,
  ): Promise<ReplayRequestRow>;
}

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * The provider of `replay`, its plan made once. A message streams its `reasoning` as a reasoning
 * item, its `text` as a `commentary` message when it calls, and each call as its own
 * `function_call` item, its arguments in `function_call_arguments.delta`s of `chunkBytes`
 * characters at the message's pace (`paceOf`) divided by the speed; for a message with no call, its
 * `text` as the `final_answer`. Reasoning and text stream in deltas of the same size at
 * `TEXT_CHARS_PER_SECOND` times the speed (D14). `model` is the model a request must name; another
 * is a mismatch, logged and still answered. The caller has refused a scenario `unservable` names a
 * call of.
 */
export function replayResponder(replay: ReplayFile, model: string = REPLAY_MODEL): ReplayResponder {
  const options = replay.options ?? {};
  const plan = servePlan(replay.scenario, new Set(options.dropped ?? []));
  const chunkBytes = options.chunkBytes ?? DEFAULT_CHUNK_BYTES;

  const answer: ReplayResponder["answer"] = async (requestJson, sink, control, log, signal) => {
    const row: ReplayRequestRow = { number: log.length + 1, at: Date.now() };
    log.push(row);
    let sent = 0;
    const emit: ResponsesSink = (event) => {
      sent += 1;
      sink(event);
    };
    const gone = () => signal?.aborted === true;
    const stoppedNow = (): boolean => control.stopped === true;
    const speed = () => control.speed ?? options.speed ?? 1;
    // The time the next delta is due: a wait is added to it, so timer lateness never accumulates;
    // a hold moves it to its end, so the deltas after it never burst.
    let due = Date.now();
    /** Waits for the next delta; false when `beforeDelta` cut the answer, which then failed. */
    const paced = async (ms: number): Promise<boolean> => {
      due += ms;
      const now = Date.now();
      if (due > now) await pause(due - now);
      if (control.beforeDelta !== undefined) {
        if ((await control.beforeDelta()) === true) {
          row.stopped = true;
          emit({
            type: "response.failed",
            response: {
              id: `resp_${String(row.number)}`,
              status: "failed",
              error: { code: REPLAY_STOPPED_CODE, message: STOPPED_TEXT },
            },
          });
          return false;
        }
        due = Math.max(due, Date.now());
      }
      return true;
    };
    const textWait = (delta: string) => (delta.length * 1000) / (TEXT_CHARS_PER_SECOND * speed());

    /** The client closed the stream: the answer never reached it whole. */
    const abandoned = () => {
      row.aborted = true;
      return false;
    };

    /**
     * Streams one output item of text: a reasoning summary or an assistant message. False when the
     * client closed the stream (the row `aborted`) or the answer failed before the item's end.
     */
    const emitText = async (
      outputIndex: number,
      item: ResponsesEvent,
      kind: "reasoning" | "message",
      text: string,
    ): Promise<boolean> => {
      emit({
        type: "response.output_item.added",
        output_index: outputIndex,
        item: kind === "reasoning" ? { ...item, summary: [] } : { ...item, content: [] },
      });
      for (const delta of deltasOf(text, chunkBytes)) {
        if (gone()) break;
        if (!(await paced(textWait(delta)))) return false;
        emit({
          type:
            kind === "reasoning"
              ? "response.reasoning_summary_text.delta"
              : "response.output_text.delta",
          output_index: outputIndex,
          ...(kind === "reasoning" ? { summary_index: 0 } : { content_index: 0 }),
          delta,
        });
      }
      if (gone()) return abandoned();
      emit({ type: "response.output_item.done", output_index: outputIndex, item });
      return true;
    };

    /** The final answer `text` after the reasoning item, when there is one. */
    const answerText = async (text: string, reasoning?: string) => {
      const id = `resp_${String(row.number)}`;
      emit({ type: "response.created", response: { id } });
      const output: ResponsesEvent[] = [];
      if (reasoning !== undefined) {
        const item = reasoningItem(row.number, reasoning);
        if (!(await emitText(0, item, "reasoning", reasoning))) return;
        output.push(item);
      }
      const item = messageItem(`msg_${String(row.number)}`, "final_answer", text);
      if (!(await emitText(output.length, item, "message", text))) return;
      output.push(item);
      emit({ type: "response.completed", response: terminalResponse(id, output) });
    };

    const serveMessage = async (message: ServedMessage) => {
      if (message.calls.length === 0) {
        await answerText(message.text ?? "", message.reasoning);
        return;
      }
      const id = `resp_${String(row.number)}`;
      emit({ type: "response.created", response: { id } });
      const output: ResponsesEvent[] = [];
      if (message.reasoning !== undefined) {
        const item = reasoningItem(row.number, message.reasoning);
        if (!(await emitText(output.length, item, "reasoning", message.reasoning))) return;
        output.push(item);
      }
      if (message.text !== undefined) {
        const item = messageItem(
          `msg_commentary_${String(row.number)}`,
          "commentary",
          message.text,
        );
        if (!(await emitText(output.length, item, "message", message.text))) return;
        output.push(item);
      }
      const texts = message.calls.map((call) => JSON.stringify(call.arguments));
      const wait = paceOf(message.ms, texts, options.intervalMs);
      const argumentWait = (delta: string) =>
        options.intervalMs === undefined ? wait(delta) / speed() : wait(delta);
      const calls: ReplayCallStream[] = [];
      row.calls = calls;
      const until = message.calls.findIndex((call) => call.id === options.until);
      const served = until === -1 ? message.calls : message.calls.slice(0, until + 1);
      for (const [index, call] of served.entries()) {
        const stream: ReplayCallStream = { id: call.id, callId: call.callId };
        calls.push(stream);
        const event: ReplayCallEvent = { call, request: row, stream };
        await control.callStart?.(event);
        if (control.stopped === true) {
          // Stopped while the call was held: it never goes out, and the stop line ends the answer.
          calls.pop();
          row.stopped = true;
          const stop = messageItem(`msg_${String(row.number)}`, "final_answer", STOPPED_TEXT);
          if (!(await emitText(output.length, stop, "message", STOPPED_TEXT))) return;
          output.push(stop);
          break;
        }
        stream.streamStartAt = Date.now();
        // A hook that held the stream does not make the deltas after it burst.
        due = Math.max(due, stream.streamStartAt);
        const argumentsJson = texts[index] ?? "{}";
        const item = functionCallItem(call.itemId, call.callId, call.tool, argumentsJson);
        const outputIndex = output.length;
        emit({
          type: "response.output_item.added",
          output_index: outputIndex,
          item: { ...item, arguments: "" },
        });
        for (const delta of deltasOf(argumentsJson, chunkBytes)) {
          if (gone()) break;
          if (!(await paced(argumentWait(delta)))) return;
          emit({
            type: "response.function_call_arguments.delta",
            output_index: outputIndex,
            item_id: call.itemId,
            delta,
          });
        }
        const held = (await control.argumentsDone?.(event)) === true;
        if (gone()) {
          // The client closed the stream: this call never reached it whole.
          stream.aborted = true;
          row.aborted = true;
          return;
        }
        // Read again: the hook awaited, and a stop may have come meanwhile.
        if (held && stoppedNow()) {
          // Stopped while its answers were held (D25): the call is never finished, so Pi runs no
          // save. Its item is out, so a completed answer would be Pi's "unfinished tool call"
          // error: the answer fails naming the stop. The call keeps no `argumentsDoneAt`.
          row.stopped = true;
          emit({
            type: "response.failed",
            response: {
              id,
              status: "failed",
              error: { code: REPLAY_STOPPED_CODE, message: STOPPED_TEXT },
            },
          });
          return;
        }
        emit({
          type: "response.function_call_arguments.done",
          output_index: outputIndex,
          item_id: call.itemId,
          arguments: argumentsJson,
        });
        emit({ type: "response.output_item.done", output_index: outputIndex, item });
        stream.argumentsDoneAt = Date.now();
        output.push(item);
      }
      emit({ type: "response.completed", response: terminalResponse(id, output) });
    };

    try {
      let payload: Json;
      try {
        const parsed: unknown = JSON.parse(requestJson);
        payload = isRecord(parsed) ? parsed : {};
      } catch {
        payload = {};
      }
      const input: readonly unknown[] = Array.isArray(payload.input) ? payload.input : [];
      const placement = placeRequest(plan, input);
      Object.assign(
        row,
        placement,
        placement.mismatch ? { mismatch: [...placement.mismatch] } : {},
      );
      if (payload.model !== model)
        (row.mismatch ??= []).push(
          `model ${JSON.stringify(payload.model)} where ${JSON.stringify(model)} is served`,
        );
      if (
        row.kind === "scripted" &&
        log.some(
          (earlier) =>
            earlier !== row &&
            earlier.kind === "scripted" &&
            earlier.turn === row.turn &&
            earlier.position === row.position,
        )
      )
        row.retry = true;
      await control.placed?.(row);
      // The client closed the stream while the request was held (a person's stop that the
      // recording holds, `stop`): nothing is answered.
      if (gone()) {
        row.aborted = true;
        return row;
      }
      // The answer's pace starts once `placed` lets it go, so a held request never bursts.
      due = Date.now();
      const message =
        row.kind === "scripted"
          ? plan.turns[(row.turn ?? 0) - 1]?.messages.find(
              (candidate) => candidate.index === row.message,
            )
          : undefined;
      if (control.stopped === true) {
        row.stopped = true;
        await answerText(STOPPED_TEXT);
      } else if (message !== undefined) {
        const sources = { structured: new Map<string, unknown>(), texts: outputTexts(plan, input) };
        let calls: ServedCall[] | undefined;
        try {
          calls = message.calls.map((call) => {
            const resolved = resolveReferences(
              call.arguments,
              sources,
              `call ${call.id}: reference to`,
            ) as Json;
            const translated = translatedArguments(resolved, call.translate ?? [], sources.texts);
            for (const path of translated.untranslated)
              (row.untranslated ??= []).push(`${call.id} ${path}`);
            return { ...call, arguments: translated.arguments };
          });
        } catch (error) {
          // An earlier result differs, so the reference finds nothing: the call cannot go out.
          row.kind = "unresolved";
          row.error = error instanceof Error ? error.message : String(error);
        }
        if (calls === undefined) await answerText(UNSCRIPTED_TEXT);
        else await serveMessage({ ...message, calls });
      } else await answerText(UNSCRIPTED_TEXT);
    } catch (error) {
      row.error = error instanceof Error ? String(error.stack ?? error) : String(error);
      if (sent === 0) await answerText(UNSCRIPTED_TEXT);
    } finally {
      row.finishedAt = Date.now();
    }
    return row;
  };
  return { plan, answer };
}
