/** The scenario format the replay core checks: what it admits, what it refuses, and its references. */
import assert from "node:assert/strict";

import { test } from "vitest";

import { HELM_CONTINUATION_KINDS, ownHelmContinuationDetailsV1 } from "@karst/chat/protocol";

import { CONTINUATION_KINDS, checkScenario, resolveReferences } from "../src/replay-responses.js";

const scenario = (fields: Record<string, unknown> = {}) => ({
  start: { starter: "empty" },
  turns: [
    {
      prompt: "build a list",
      route: "/",
      messages: [
        {
          ms: 900,
          text: "Reading.",
          calls: [
            { id: "a", tool: "get_guidance", arguments: { topic: "data" } },
            { id: "b", tool: "update_plan", fixedBytes: 26 },
          ],
        },
        {
          calls: [
            {
              id: "c",
              tool: "source_edit",
              arguments: { path: "src/app.tsx" },
              recorded: {
                status: "saved",
                codes: [],
                rendered: { outcome: "not-observed", reason: "timeout" },
              },
            },
          ],
        },
        { text: "Done." },
      ],
    },
    { prompt: "again", messages: [{ calls: [{ id: "d", tool: "source_read", arguments: {} }] }] },
  ],
  ...fields,
});
const parse = (value: unknown) => checkScenario(JSON.parse(JSON.stringify(value)));
const GUIDANCE = { id: "a", tool: "get_guidance", arguments: { topic: "data" } };
const withCall = (call: unknown) =>
  scenario({ turns: [{ prompt: "p", messages: [{ calls: [GUIDANCE, call] }] }] });

test("start holds files, a starter or both", () => {
  assert.throws(() => parse(scenario({ start: {} })), /start must hold files, a starter or both/u);
  parse(scenario({ start: { starter: "empty", files: { "src/a.ts": "" } } }));
  assert.throws(
    () => parse(scenario({ start: { files: { "../a.ts": "" } } })),
    /must be a path inside the project/u,
  );
  parse(scenario({ start: { files: { "src/app.tsx": "x" }, database: "sqlite", envKeys: ["K"] } }));
});

test("an unknown field, a repeated id and a call with both forms refuse", () => {
  assert.throws(() => parse(scenario({ steps: 3 })), /scenario: steps is not a scenario field/u);
  assert.throws(
    () => parse(scenario({ turns: [{ prompt: "", messages: [{ text: "Done." }] }] })),
    /turns\[0\]\.prompt must be the prompt's text/u,
  );
  assert.throws(
    () => parse(withCall({ id: "a", tool: "x", arguments: {} })),
    /calls\[1\]\.id must be a unique non-empty string/u,
  );
  assert.throws(
    () => parse(withCall({ id: "z", tool: "x", arguments: {}, fixedBytes: 1 })),
    /must hold exactly one of arguments and fixedBytes/u,
  );
  assert.throws(
    () => parse(withCall({ id: "z", tool: "x", arguments: {}, group: "reads" })),
    /group must be one of source-read/u,
  );
  assert.throws(
    () =>
      parse(
        withCall({
          id: "z",
          tool: "x",
          arguments: {},
          recorded: { codes: "KST_UNRESOLVED_IDENTIFIER" },
        }),
      ),
    /recorded\.codes must be a list of diagnostic codes/u,
  );
});

test("a continuation turn holds its note and details, follows a turn, and takes no route", () => {
  const prompt = { prompt: "p", messages: [{ text: "ok" }] };
  const continuation = {
    kind: "continuation",
    prompt: "Automatic continuation; the person did not write this message.",
    details: { v: 1, kind: "plan", triggerTurn: true, count: 1, limit: 3 },
    messages: [{ text: "went on" }],
  };
  parse(scenario({ turns: [prompt, continuation, { ...prompt, stopped: true }] }));
  const refused = (turns: unknown[], pattern: RegExp) =>
    assert.throws(() => parse(scenario({ turns })), pattern);
  refused([continuation], /turns\[0\]\.kind must not be continuation on the first turn/u);
  refused([prompt, { ...continuation, route: "/" }], /route is not taken by a continuation/u);
  refused([prompt, { ...continuation, details: "plan" }], /details must be the continuation's/u);
  refused([{ ...prompt, details: {} }], /details is taken only by a continuation turn/u);
  refused([{ ...prompt, stopped: false }], /stopped must be true/u);
  refused([{ ...prompt, kind: "steer" }], /kind must be prompt or continuation/u);
  refused([{ ...prompt, stopped: true }, continuation], /must not follow a stopped turn/u);
});

test("a continuation's details are admitted exactly when Helm's service decodes them", () => {
  assert.deepEqual(CONTINUATION_KINDS, [...HELM_CONTINUATION_KINDS]);
  const good = { v: 1, kind: "plan", triggerTurn: true, count: 1, limit: 3 };
  const samples: unknown[] = [
    good,
    ...HELM_CONTINUATION_KINDS.map((kind) => ({ ...good, kind })),
    { ...good, count: 3 },
    { ...good, limit: 1 },
    {},
    { ...good, v: 2 },
    { ...good, kind: "other" },
    { ...good, triggerTurn: false },
    { ...good, count: 0 },
    { ...good, count: 4 },
    { ...good, limit: 4 },
    { ...good, count: 1.5 },
    "plan",
  ];
  const decodes = (details: unknown) => {
    try {
      ownHelmContinuationDetailsV1(details);
      return true;
    } catch {
      return false;
    }
  };
  const admitted = (details: unknown) => {
    try {
      parse(
        scenario({
          turns: [
            { prompt: "p", messages: [{ text: "ok" }] },
            { kind: "continuation", prompt: "n", details, messages: [{ text: "ok" }] },
          ],
        }),
      );
      return true;
    } catch {
      return false;
    }
  };
  for (const details of samples)
    assert.equal(admitted(details), decodes(details), JSON.stringify(details));
  // The format takes no field the record does not hold; the decoder drops one.
  assert.equal(admitted({ ...good, extra: 1 }), false);
});

test("a reference names an earlier sent call and resolves from its result", () => {
  const reference = { $result: "a", pointer: "/elements/0/address" };
  parse(withCall({ id: "z", tool: "x", arguments: { parent: reference } }));
  assert.throws(
    () =>
      parse(withCall({ id: "z", tool: "x", arguments: { parent: { $result: "z", pointer: "" } } })),
    /\$result must name an earlier sent call/u,
  );
  assert.throws(
    () =>
      parse(withCall({ id: "z", tool: "x", arguments: { handle: { $text: "a", match: "x" } } })),
    /match must be a regular expression with a capture group/u,
  );
  const results = {
    structured: new Map([["a", { elements: [{ address: "site:1" }] }]]),
    texts: new Map([["a", "#h1 header\n#h2 main"]]),
  };
  assert.deepEqual(
    resolveReferences(
      { parent: reference, handle: { $text: "a", match: "^(#\\S+) main" } },
      results,
      "call z: reference to",
    ),
    { parent: "site:1", handle: "#h2" },
  );
  assert.throws(
    () => resolveReferences({ $result: "a", pointer: "/none" }, results, "call z: reference to"),
    /call z: reference to a: \/none names nothing in that result/u,
  );
});

const withCalls = (calls: readonly unknown[]) =>
  scenario({ turns: [{ prompt: "p", messages: [{ calls }] }] });

test("a reference refuses a malformed pointer, an unknown field and a fixed call", () => {
  const reading = { id: "r", tool: "application_read", arguments: {} };
  const fixed = { id: "f", tool: "update_plan", fixedBytes: 26 };
  const writing = (target: unknown) => ({
    id: "w",
    tool: "application_write",
    arguments: { operations: [{ kind: "jsx.remove", target }] },
  });
  const ok = { $result: "r", pointer: "/elements/0/address" };
  const text = { $text: "r", match: "^(#\\S+) main" };
  const cases: [readonly unknown[], RegExp][] = [
    [[reading, writing({ ...ok, pointer: "elements" })], /pointer must be a JSON pointer/u],
    [[reading, writing({ ...ok, index: 0 })], /index is not a reference field/u],
    [[reading, fixed, writing({ ...text, $text: "f" })], /\$text must name an earlier sent call/u],
    [[reading, writing({ ...text, match: "(" })], /match must be a regular expression with a/u],
    [[reading, writing({ ...text, pointer: "/a" })], /pointer is not a reference field/u],
  ];
  for (const [calls, message] of cases) assert.throws(() => parse(withCalls(calls)), message);
  // A request field the tool does not know passes through.
  const parsed = parse(withCalls([{ ...reading, arguments: { node: "x", elements: true } }]));
  assert.deepEqual(parsed.turns[0]?.messages[0]?.calls?.[0]?.arguments, {
    node: "x",
    elements: true,
  });

  // A node read's text: the JSON block, then one block per base with a short handle per row.
  const texts = new Map([
    ["r", '{"outcome":"read"}\nbase b3:ab:src/a.tsx\n#Page:s5 main\n#Page:s6 header in #Page:s5'],
  ]);
  const structured = new Map([["r", { elements: [{ address: "b3:ab:src/a.tsx#Page:s5" }] }]]);
  assert.deepEqual(
    resolveReferences(
      {
        base: { $text: "r", match: "^base (\\S+)$" },
        operations: [
          { target: { $text: "r", match: "^(#\\S+) header" } },
          { sibling: { $result: "r", pointer: "/elements/0/address" } },
        ],
      },
      { structured, texts },
      "ref",
    ),
    {
      base: "b3:ab:src/a.tsx",
      operations: [{ target: "#Page:s6" }, { sibling: "b3:ab:src/a.tsx#Page:s5" }],
    },
  );
  assert.throws(
    () =>
      resolveReferences(
        { t: { $text: "r", match: "^(#\\S+) footer" } },
        { structured, texts },
        "ref",
      ),
    /ref r: \^\(#\\S\+\) footer matches nothing in its text/u,
  );
});

test("expect takes only the fixed checks", () => {
  parse(
    scenario({
      expect: [
        { "no-journal": "KST_PREVIEW_BLOCKS_DATA_ACCESS" },
        "no-refused-write",
        { rendered: "shown" },
        "no-divergence",
        "no-unscripted",
      ],
    }),
  );
  assert.throws(() => parse(scenario({ expect: ["no-errors"] })), /expect\[0\] must be one of/u);
  assert.throws(
    () => parse(scenario({ expect: [{ "no-journal": "4843" }] })),
    /expect\[0\] must give no-journal a value/u,
  );
  assert.throws(
    () => parse(scenario({ expect: [{ "no-refused-write": true }] })),
    /expect\[0\] is the bare name "no-refused-write"/u,
  );
});

test("a replay head holds a title and a description", () => {
  parse(scenario({ replay: { title: "Notes", description: "A notes list." } }));
  assert.throws(
    () => parse(scenario({ replay: { title: "Notes" } })),
    /replay\.description must be text/u,
  );
  assert.throws(
    () => parse(scenario({ replay: { title: "Notes", description: "x", starter: "empty" } })),
    /replay\.starter is not a replay field/u,
  );
});

test("an answer takes the forms of its held tool", () => {
  const questions = [
    { question: "Which colour?", options: [{ label: "Blue" }, { label: "Red" }] },
    { question: "Anything else?" },
  ];
  const ask = (answer: unknown) => ({
    id: "q",
    tool: "ask_questions",
    arguments: { questions },
    answer,
  });
  const answered = {
    answers: [
      { question: "Which colour?", selected: ["Blue"], custom: "" },
      { question: "Anything else?", selected: [], custom: "Big text" },
    ],
  };
  parse(withCall(ask(answered)));
  parse(withCall(ask({ skipped: true })));
  parse(withCall({ id: "f", tool: "await_program", arguments: {}, answer: { value: { n: 1 } } }));
  parse(withCall({ id: "f", tool: "await_program", arguments: {}, answer: { cancelled: true } }));
  const dated = 'karst.server-operation.v1/value/dated\n{"status":"answered"}';
  parse(
    withCall({
      id: "f",
      tool: "await_program",
      arguments: {},
      answer: { value: { at: "1970-01-01T00:00:00.000Z" }, encoded: dated },
    }),
  );
  for (const tool of ["data_update", "data_remove"]) {
    parse(withCall({ id: "d", tool, arguments: {}, answer: { confirm: true } }));
    parse(withCall({ id: "d", tool, arguments: {}, answer: { decline: true } }));
  }
  const answers = answered.answers;
  const cases: [unknown, RegExp][] = [
    [ask({ cancelled: true }), /answer must be one of \{answers\}, \{skipped\}/u],
    [ask({ skipped: false }), /answer\.skipped must be true/u],
    [ask({ answers, skipped: true }), /answer must be one of/u],
    [ask({ answers: answers.slice(1) }), /answer\.answers must hold one answer per question/u],
    [
      ask({ answers: [answers[0], { ...answers[1], question: "Other?" }] }),
      /answers\[1\]\.question must be its question's text/u,
    ],
    [
      ask({ answers: [answers[0], { question: "Anything else?", selected: [] }] }),
      /answers\[1\] must be \{question, selected, custom\}/u,
    ],
    [
      ask({ answers: [{ ...answers[0], selected: "Blue" }, answers[1]] }),
      /answers\[0\]\.selected must be a list of option labels/u,
    ],
    [
      { id: "f", tool: "await_program", arguments: {}, answer: { skipped: true } },
      /answer must be one of \{value\}, \{cancelled\}/u,
    ],
    [
      { id: "s", tool: "source_edit", arguments: {}, answer: { value: 1 } },
      /answer must be one of \{preview\}/u,
    ],
    [
      { id: "f", tool: "await_program", arguments: {}, answer: { value: 1, encoded: "{}" } },
      /answer\.encoded must be codec bytes/u,
    ],
    [
      {
        id: "f",
        tool: "await_program",
        arguments: {},
        answer: { cancelled: true, encoded: dated },
      },
      /answer must be one of \{value\}, \{cancelled\}/u,
    ],
    [
      { id: "d", tool: "data_update", arguments: {}, answer: { value: 1 } },
      /answer must be one of \{confirm\}, \{decline\}/u,
    ],
    [
      { id: "d", tool: "data_remove", arguments: {}, answer: { confirm: false } },
      /answer\.confirm must be true/u,
    ],
    [
      { id: "d", tool: "data_remove", arguments: {}, answer: { confirm: true, decline: true } },
      /answer must be one of \{confirm\}, \{decline\}/u,
    ],
    [
      { id: "d", tool: "data_find", arguments: {}, answer: { confirm: true } },
      /answer is taken only by ask_questions, await_program, source_edit, application_write, apply_patch, data_update and data_remove/u,
    ],
  ];
  for (const [call, message] of cases) assert.throws(() => parse(withCall(call)), message);
});

test("a streamed save's answer is its preview answers: consent, choices by misfit id, renames by question id", () => {
  const save = (tool: string, preview: unknown) => ({
    id: "s",
    tool,
    arguments: {},
    answer: { preview },
  });
  const misfit = "enum/volunteer/role/front%20desk";
  const rename = "rename/field/volunteer/name";
  for (const tool of ["source_edit", "application_write", "apply_patch"])
    parse(
      withCall(
        save(tool, {
          consent: true,
          choices: {
            [misfit]: { action: "map-value", to: "reception" },
            "not-null/volunteer/shift": { action: "set-value", value: 0 },
            "unique/volunteer/email": { action: "keep-one" },
          },
          renames: {
            [rename]: { action: "rename", to: "fullName" },
            other: { action: "unrelated" },
          },
        }),
      ),
    );
  parse(withCall(save("source_edit", { consent: false })));
  const cases: [unknown, RegExp][] = [
    [{}, /answer\.preview must hold consent, choices or renames, and nothing else/u],
    [{ consent: true, questionId: "e:1" }, /answer\.preview must hold consent, choices or/u],
    [{ consent: "yes" }, /answer\.preview\.consent must be true or false/u],
    [{ choices: {} }, /answer\.preview\.choices must map ids to answers/u],
    [{ choices: [] }, /answer\.preview\.choices must map ids to answers/u],
    [
      { choices: { [misfit]: { action: "rename", to: "x" } } },
      /answer\.preview\.choices\["enum\/volunteer\/role\/front%20desk"\]\.action must be one of map-value, set-value/u,
    ],
    [
      { choices: { [misfit]: { action: "map-value" } } },
      /choices\["enum\/volunteer\/role\/front%20desk"\] must be \{action, to\}/u,
    ],
    [
      { choices: { [misfit]: { action: "keep-one", to: "x" } } },
      /choices\["enum\/volunteer\/role\/front%20desk"\] must be \{action\}/u,
    ],
    [{ choices: { [misfit]: { action: "set-value" } } }, /must be \{action, value\}/u],
    [
      { renames: { [rename]: { action: "map-value", to: "x" } } },
      /answer\.preview\.renames\["rename\/field\/volunteer\/name"\]\.action must be one of rename, unrelated/u,
    ],
    [{ renames: { [rename]: { action: "rename", to: "" } } }, /must be \{action, to\}/u],
  ];
  for (const [preview, message] of cases)
    assert.throws(() => parse(withCall(save("application_write", preview))), message);
  assert.throws(
    () => parse(withCall({ ...save("source_edit", { consent: true }), answer: { consent: true } })),
    /answer must be one of \{preview\}/u,
  );
});

test("a recorded result is taken only by a photo call, and only as an ok or refused outcome", () => {
  const found = { revision: 1, outcome: "ok", photos: [{ id: "p1" }], diagnostics: [] };
  parse(withCall({ id: "p", tool: "photo_search", arguments: { query: "x" }, result: found }));
  parse(
    withCall({
      id: "p",
      tool: "photo_use",
      arguments: { ids: ["p1"] },
      result: { ...found, outcome: "refused" },
    }),
  );
  assert.throws(
    () => parse(withCall({ id: "p", tool: "source_read", arguments: {}, result: found })),
    /result is taken only by photo_search, photo_use, data_create and app_act/u,
  );
  for (const result of [{ ...found, outcome: "error" }, { outcome: "ok", photos: [] }, "ok"])
    assert.throws(
      () => parse(withCall({ id: "p", tool: "photo_search", arguments: {}, result })),
      /result must hold an ok or refused outcome, photos and diagnostics/u,
    );
});

test("a data_create result holds one recorded row id per row of its data", () => {
  const ID = "713c0d3d-7516-8f92-9839-4f02682160e5";
  const create = (ids: unknown, data: unknown[] = [{ name: "a" }]) =>
    withCall({ id: "c", tool: "data_create", arguments: { collection: "t", data }, result: ids });
  parse(create({ ids: [ID] }));
  // An id's form is the host's to check, when the call's metadata carries it.
  parse(create({ ids: ["row-1"] }));
  for (const ids of [
    { ids: [ID, ID.replace("7", "8")] },
    { ids: [1] },
    { ids: [""] },
    { ids: [] },
    { ids: [ID], more: 1 },
    [ID],
  ])
    assert.throws(() => parse(create(ids)), /result must be \{ids\}, one row id per row/u);
});

test("an app_act result holds its recorded step results", () => {
  const act = (result: unknown) =>
    withCall({
      id: "act",
      tool: "app_act",
      arguments: { intent: "x", snapshotId: "page_1", steps: [{ kind: "click", t: 1 }] },
      result,
    });
  parse(act({ steps: [{ kind: "click", outcome: "target-covered", detail: "covered" }] }));
  for (const result of [
    { steps: [] },
    { steps: [{ kind: "click" }] },
    { steps: [{ outcome: "ok" }] },
    { steps: ["ok"] },
    { steps: [{ kind: "click", outcome: "ok" }], more: 1 },
    [{ kind: "click", outcome: "ok" }],
  ])
    assert.throws(() => parse(act(result)), /result must be \{steps\}, the recorded step results/u);
});

test("a translation names a text argument, a call of an earlier message and a pointer", () => {
  const observe = { id: "o", tool: "app_observe", arguments: {} };
  const act = (translate: unknown) => ({
    id: "a",
    tool: "app_act",
    arguments: { snapshotId: "page_1", steps: [] },
    translate,
  });
  const two = (translate: unknown) =>
    scenario({
      turns: [{ prompt: "p", messages: [{ calls: [observe] }, { calls: [act(translate)] }] }],
    });
  const entry = { path: "arguments.snapshotId", from: "o", at: "/page/snapshotId" };
  parse(two([entry]));
  assert.throws(() => parse(two([])), /translate must be a non-empty list/u);
  assert.throws(
    () => parse(two([{ ...entry, path: "arguments.steps" }])),
    /translate\[0\]\.path must name a text value of the call's arguments/u,
  );
  assert.throws(
    () => parse(two([{ ...entry, path: "snapshotId" }])),
    /path must name a text value/u,
  );
  assert.throws(
    () => parse(two([{ ...entry, at: "page" }])),
    /translate\[0\]\.at must be a JSON pointer/u,
  );
  assert.throws(() => parse(two([{ ...entry, extra: 1 }])), /extra is not a translate field/u);
  // A call of the same message has no output yet; an unknown one has none at all.
  assert.throws(
    () =>
      parse(scenario({ turns: [{ prompt: "p", messages: [{ calls: [observe, act([entry])] }] }] })),
    /translate\[0\]\.from must name a sent call of an earlier message/u,
  );
  assert.throws(
    () => parse(two([{ ...entry, from: "zz" }])),
    /from must name a sent call of an earlier message/u,
  );
});

test("an app write follows start, a turn's prompt or a sent call, in order, once per id", () => {
  const write = (after: string, invocationId = `inv:${after}`) => ({
    after,
    invocationId,
    callableId: "app/deals.tsx#save",
    version: "v1",
    args: "karst.server-operation.v1/tuple\n[]",
    meaning: "Save a deal",
    recorded: { terminalKind: "succeeded" },
  });
  parse(scenario({ app: [write("start"), write("t1"), write("a"), write("c"), write("t2")] }));
  const rejected = { terminalKind: "rejected", code: "KST_REFERENCE_CONSTRAINT_VIOLATED" };
  parse(scenario({ app: [{ ...write("d"), recorded: rejected }] }));
  const refused = (app: unknown[], pattern: RegExp) =>
    assert.throws(() => parse(scenario({ app })), pattern);
  refused([write("t3")], /app\[0\]\.after must be start, t<N> or a sent call/u);
  refused([write("zz")], /app\[0\]\.after must be start, t<N> or a sent call/u);
  // `b` is a fixedBytes call: the replay sees no result of it.
  refused([write("b")], /app\[0\]\.after must be start, t<N> or a sent call/u);
  refused([write("c"), write("a")], /app\[1\]\.after must not come before the write before it/u);
  refused([write("a", "inv:x"), write("c", "inv:x")], /app\[1\]\.invocationId must be unique/u);
  refused([{ ...write("a"), args: 3 }], /app\[0\]\.args must be text/u);
  refused([{ ...write("a"), recorded: {} }], /app\[0\]\.recorded\.terminalKind must be a kind/u);
  refused([{ ...write("a"), extra: 1 }], /app\[0\]\.extra is not an app write field/u);
});
