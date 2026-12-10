/**
 * The harness's pure parts: helpers, crawl, Playwright adapter over a fake page, manifest and
 * spend guard. No model and no browser. `conversation.test.mjs` covers the conversation routes.
 */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { describe } from "node:test";
import { fileURLToPath } from "node:url";

import { adminLinkIn, enableAccounts, signUpAdmin, withCookies } from "./accounts.mjs";
import {
  auditRound,
  HELM_OPEN_KEY,
  readMainTextInPage,
  readRenderedPage,
  SCREENSHOT_STYLE,
  summarizeRound,
} from "./browser-audit.mjs";
import {
  applyFrameToTurn,
  buildMessage,
  containsText,
  countFrame,
  createCounters,
  countStatuses,
  createTurn,
  evaluateAssertion,
  followUpFailure,
  hasLinkToPath,
  frameLine,
  landedState,
  mainContains,
  observedPaths,
  selectBrief,
  summarizeTurns,
  toolResultStatus,
  trialVerdict,
  validateBriefs,
} from "./helpers.mjs";
import {
  armInstructionSet,
  decideRun,
  expandSchedule,
  liveRunBlockers,
  MANIFEST_SCHEMA,
  parseManifest,
  SPEND_FLAG,
} from "./manifest.mjs";
import { dispatchSchedule, loadGate, parallelProblem, piVersionOf, variantHash } from "./host.mjs";
import { CLIENT_ATTRIBUTE, openHelmPage, SELECTED_SESSION_KEY } from "./page-context.mjs";
import { createReportWriter, newReport, writeFileAtomically } from "./report.mjs";
import { auditSite } from "./site-audit.mjs";
import { prepareStarts, runInGroup, serviceCommand, startOf } from "./start.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPOSITORY = join(HERE, "../..");
const briefs = JSON.parse(await readFile(join(HERE, "briefs.json"), "utf8"));
const main = (text, hrefs = []) => ({
  innerText: text,
  segments: text === "" ? [] : [text],
  hrefs,
});

describe("briefs", () => {
  const RECORDS = [
    "todo",
    "tracker",
    "customers-orders",
    "reading-list",
    "reading-list-not-found",
    "support-dashboard",
    "class-booking",
    "kanban",
    "cafe-menu",
    "volunteer-rota",
    "plant-stock",
    "recipe-box",
    "tool-library",
    "plant-watering",
    "physio-clinic",
    "flat-expenses",
    "maker-workshops",
    "bike-shop",
  ];
  /** A well-formed brief of one step, for the refusal cases. */
  const step = { prompt: "Show e", expect: "e" };
  const brief = { prompt: "p", answer: "a", followUps: [step] };

  test("keep upstream's three and add the record apps, all well formed", () => {
    assert.deepEqual(validateBriefs(briefs), []);
    for (const id of ["stargazing", "bakery", "editorial", "todo", "tracker", "customers-orders"]) {
      assert.ok(Object.hasOwn(briefs, id), id);
    }
  });

  test("a step's expected text is not in the words a transcript would show before it", () => {
    for (const [id, item] of Object.entries(briefs)) {
      item.followUps.forEach(({ expect }, index) => {
        const earlier = [
          buildMessage(item),
          ...item.followUps.slice(0, index).map(({ prompt }) => prompt),
        ];
        assert.equal(containsText(earlier.join("\n"), expect), false, `${id} step ${index + 1}`);
      });
    }
  });

  test("selecting by id, the first by default, and refusing an unknown id", () => {
    const first = Object.keys(briefs)[0];
    assert.equal(selectBrief(briefs).id, first);
    assert.deepEqual(selectBrief(briefs, "todo").followUps, briefs.todo.followUps);
    assert.throws(() => selectBrief(briefs, "missing"), /Unknown brief "missing".*editorial/u);
    assert.throws(() => selectBrief(briefs, "toString"), /Unknown brief/u);
  });

  test("validation needs at least one follow-up step, and refuses the single-step fields", () => {
    for (const followUps of [undefined, [], "Show e"]) {
      assert.deepEqual(validateBriefs({ bad: { ...brief, followUps } }), [
        "bad.followUps must list at least one step",
      ]);
    }
    const single = { prompt: "p", answer: "a", followUp: "Show e", followUpExpect: "e" };
    assert.deepEqual(validateBriefs({ bad: single }), [
      'bad has unknown key "followUp"',
      'bad has unknown key "followUpExpect"',
      "bad.followUps must list at least one step",
    ]);
    assert.deepEqual(validateBriefs({ bad: { ...brief, followUps: [step, { ...step, x: 1 }] } }), [
      'bad.followUps[1] has unknown key "x"',
    ]);
  });

  test("validation refuses a step with no prompt or no expected text", () => {
    assert.deepEqual(validateBriefs({ bad: { ...brief, followUps: [{ prompt: "f" }] } }), [
      "bad.followUps[0].expect must be text",
    ]);
    assert.deepEqual(
      validateBriefs({ bad: { ...brief, followUps: [step, { prompt: " ", expect: " " }] } }),
      ["bad.followUps[1].prompt must be text", "bad.followUps[1].expect must be text"],
    );
  });

  test("validation refuses an expected text its step does not state with its case", () => {
    const labelled = { prompt: 'Label it "Spots left".', expect: "Spots left" };
    assert.deepEqual(validateBriefs({ ok: { ...brief, followUps: [labelled] } }), []);
    for (const expect of ["spots left", "Seats left"]) {
      assert.deepEqual(
        validateBriefs({ bad: { ...brief, followUps: [step, { ...labelled, expect }] } }),
        ["bad.followUps[1].expect must be text its prompt states, with its case"],
      );
    }
    // Each step's label is checked against its own prompt, not another step's.
    assert.deepEqual(
      validateBriefs({
        bad: { ...brief, followUps: [labelled, { prompt: "Show e", expect: "Spots left" }] },
      }),
      ["bad.followUps[1].expect must be text its prompt states, with its case"],
    );
  });

  test("validation takes mapMisfits as old enum values to new ones, on a confirmData step only", () => {
    const map = { "front desk": "Reception" };
    assert.deepEqual(
      validateBriefs({
        ok: { ...brief, followUps: [{ ...step, confirmData: true, mapMisfits: map }] },
      }),
      [],
    );
    assert.deepEqual(
      validateBriefs({ bad: { ...brief, followUps: [{ ...step, mapMisfits: map }] } }),
      ["bad.followUps[0].mapMisfits needs confirmData: true"],
    );
    for (const mapMisfits of [{}, ["Reception"], { "front desk": " " }, { "front desk": 1 }]) {
      assert.deepEqual(
        validateBriefs({
          bad: { ...brief, followUps: [{ ...step, confirmData: true, mapMisfits }] },
        }),
        ["bad.followUps[0].mapMisfits must map old enum values to new ones, as text"],
      );
    }
  });

  test("a label with punctuation passes when its prompt quotes it", () => {
    const pot = {
      prompt: 'Change the pot size, and head the column "Pot (litres)".',
      expect: "Pot (litres)",
    };
    assert.deepEqual(validateBriefs({ ok: { ...brief, followUps: [pot] } }), []);
    assert.equal(containsText("Name Pot (litres) Price", "Pot (litres)", true), true);
  });

  test("validation names a malformed assertion, in the build or a step", () => {
    const problems = validateBriefs({
      bad: {
        ...brief,
        buildAssertions: [{ path: "x", contains: "y" }],
        followUps: [step, { ...step, assertions: [{ path: "/" }] }],
      },
    });
    assert.equal(problems.length, 2);
    assert.match(problems[0], /bad\.followUps\[1\]\.assertions has an invalid assertion/u);
    assert.match(problems[1], /bad\.buildAssertions has an invalid assertion/u);
  });

  test("records marks the apps that keep what a person adds; validation refuses a non-boolean", () => {
    assert.deepEqual(
      Object.keys(briefs).filter((id) => briefs[id].records === true),
      RECORDS,
    );
    for (const item of Object.values(briefs)) assert.notEqual(item.records, false);
    assert.deepEqual(validateBriefs({ ok: { ...brief, records: false } }), []);
    assert.deepEqual(validateBriefs({ bad: { ...brief, records: "yes" } }), [
      "bad.records must be true or false",
    ]);
  });

  test("confirmData marks the steps that change stored data; validation refuses a non-boolean", () => {
    const confirming = Object.entries(briefs).flatMap(([id, item]) =>
      item.followUps.flatMap((entry, index) =>
        entry.confirmData === true ? [`${id}.${String(index + 1)}`] : [],
      ),
    );
    assert.deepEqual(confirming, [
      "bakery.1",
      "editorial.1",
      "cafe-menu.1",
      "volunteer-rota.2",
      "plant-stock.1",
      "physio-clinic.2",
      "flat-expenses.2",
      "maker-workshops.3",
    ]);
    for (const item of Object.values(briefs)) {
      for (const entry of item.followUps) assert.notEqual(entry.confirmData, false);
    }
    const followUps = (confirmData) => [step, { ...step, confirmData }];
    assert.deepEqual(validateBriefs({ ok: { ...brief, followUps: followUps(true) } }), []);
    assert.deepEqual(validateBriefs({ bad: { ...brief, followUps: followUps("yes") } }), [
      "bad.followUps[1].confirmData must be true or false",
    ]);
  });

  test("seeds are values the brief states; validation refuses others", () => {
    assert.deepEqual(
      Object.keys(briefs).filter((id) => briefs[id].seeds !== undefined),
      RECORDS,
    );
    const seeded = { ...brief, prompt: "Start with Dune." };
    assert.deepEqual(validateBriefs({ ok: { ...seeded, seeds: ["Dune"] } }), []);
    for (const seeds of [[], "Dune", ["Piranesi"], [1]]) {
      assert.deepEqual(validateBriefs({ bad: { ...seeded, seeds } }), [
        "bad.seeds must be values the prompt or answer states",
      ]);
    }
  });

  test("accounts starts the briefs that need sign-in with auth on; validation refuses a non-boolean", () => {
    assert.deepEqual(
      Object.keys(briefs).filter((id) => briefs[id].accounts === true),
      ["maker-workshops"],
    );
    for (const item of Object.values(briefs)) assert.notEqual(item.accounts, false);
    assert.deepEqual(validateBriefs({ ok: { ...brief, accounts: true } }), []);
    assert.deepEqual(validateBriefs({ bad: { ...brief, accounts: "yes" } }), [
      "bad.accounts must be true or false",
    ]);
  });

  // Sweep16 (2026-12-08): the audit reads `<main>` only, so each assertion is text a correct app
  // must show there. These follow from the starting rows the brief states.
  test("flat-expenses' starting rows give the balances and the one fewest-payments answer it asserts", () => {
    const flat = briefs["flat-expenses"];
    const expenses = [
      { paid: "Ana", amount: 84, for: "groceries", shared: ["Ana", "Ben", "Chloe", "Dev"] },
      { paid: "Ben", amount: 30, for: "internet", shared: ["Ben", "Dev"] },
      { paid: "Ben", amount: 81, for: "electricity", shared: ["Ben", "Chloe", "Dev"] },
    ];
    for (const expense of expenses) {
      assert.ok(
        flat.prompt.includes(`${expense.paid} paid ${expense.amount}.00 for ${expense.for}`),
      );
    }
    const balance = { Ana: 0, Ben: 0, Chloe: 0, Dev: 0 };
    for (const { paid, amount, shared } of expenses) {
      balance[paid] += amount;
      for (const name of shared) balance[name] -= amount / shared.length;
    }
    assert.deepEqual(balance, { Ana: 63, Ben: 48, Chloe: -48, Dev: -63 });
    // Two creditors: two payments settle it only through the two pairs that cancel exactly.
    const pairs = Object.entries(balance).flatMap(([debtor, owes]) =>
      Object.entries(balance)
        .filter(([, owed]) => owes < 0 && owed > 0 && owed === -owes)
        .map(([creditor]) => `${debtor} pays ${creditor}`),
    );
    assert.deepEqual(pairs, ["Chloe pays Ben", "Dev pays Ana"]);
    const asserted = (assertions) => assertions.map(({ contains }) => contains);
    assert.ok(asserted(flat.buildAssertions).includes("63"));
    assert.deepEqual(asserted(flat.followUps[0].assertions).slice(1), [
      "Dev pays Ana",
      "Chloe pays Ben",
    ]);
    // Food is the groceries alone; every bar shows its total.
    assert.ok(asserted(flat.followUps[1].assertions).includes("84"));
  });

  test("bike-shop seeds a part below 5 and asserts the stock the job leaves", () => {
    const bike = briefs["bike-shop"];
    assert.ok(bike.prompt.includes('"Chain 11-speed", SKU CH-11, 24.00, 3 in stock'));
    assert.ok(bike.prompt.includes("20 in stock"));
    assert.ok(bike.prompt.includes("then add a job for Maria Costa's road bike"));
    assert.deepEqual(
      bike.buildAssertions.filter(({ path }) => path === "/parts").map(({ contains }) => contains),
      ["BP-01", "CH-11", "19"],
    );
    assert.deepEqual(bike.followUps[0].assertions.at(-1), {
      path: "/parts",
      contains: "Reorder soon",
    });
    assert.deepEqual(bike.followUps[3].assertions.at(-1), {
      path: "/reports",
      contains: "Brake pads",
    });
  });

  test("the four briefs of 2026-11-27 keep their approved steps in order", () => {
    assert.deepEqual(
      briefs["volunteer-rota"].followUps.map(({ expect }) => expect),
      ["Unfilled only", "Reception", "Shifts booked", "Rota for the week"],
    );
    for (const id of ["plant-stock", "recipe-box", "tool-library"]) {
      assert.equal(briefs[id].followUps.length, 1, id);
    }
    for (const id of ["volunteer-rota", "plant-stock", "recipe-box", "tool-library"]) {
      assert.equal(briefs[id].answer, briefs.todo.answer, id);
    }
  });

  // HUMAN 2026-11-27: approved text, verbatim. dog-walker has no build assertion: its build needs a
  // clean round only (pages render, no error, main not empty).
  test("dog-walker and plant-watering keep their approved text", () => {
    const answer = "Use your best judgement for anything I have not specified, and build it.";
    assert.deepEqual(briefs["dog-walker"], {
      prompt: "Make me a website for my dog-walking business.",
      answer,
      followUps: [
        {
          prompt:
            'Add a page at /prices with the heading "Walk prices", listing a 30-minute walk for £12 and a 60-minute walk for £20.',
          expect: "Walk prices",
          assertions: [{ path: "/prices", contains: "Walk prices" }],
        },
      ],
    });
    assert.deepEqual(briefs["plant-watering"], {
      prompt:
        "I need something to keep track of my houseplants and when I last watered them. I have a Monstera I watered on Monday.",
      answer,
      followUps: [
        {
          prompt:
            'Add how often each plant needs water, in days, shown in a column headed "Water every (days)". The Monstera needs water every 7 days.',
          expect: "Water every (days)",
        },
      ],
      records: true,
      seeds: ["Monstera"],
      buildAssertions: [{ path: "/", contains: "Monstera" }],
    });
  });

  test("the message carries the answer, which holds facts the build's assertions rely on", () => {
    const message = buildMessage(briefs.editorial);
    assert.ok(message.includes("/stories/canal-wildlife"));
    assert.ok(message.startsWith(briefs.editorial.prompt));
  });
});

describe("reading main", () => {
  test("finds expected text as whole words or numbers, ignoring case", () => {
    assert.equal(containsText("Country sourdough £5.20", "5.20"), true);
    assert.equal(containsText("M15.20 3L25.207 9", "5.20"), false);
    assert.equal(containsText("Join Our Next Night", "Join our next night"), true);
    assert.equal(containsText("Riversides", "Rivers"), false);
  });

  test("matches case when asked, on the reading that keeps it", () => {
    assert.equal(containsText("3 of 12 spots left", "Spots left", true), false);
    assert.equal(containsText("Spots left: 3", "Spots left", true), true);
    // `uppercase` changes innerText, not the text nodes.
    const shouted = { innerText: "SPOTS LEFT: 3", segments: ["Spots left: 3"], hrefs: [] };
    assert.equal(mainContains(shouted, "Spots left", true), true);
    assert.equal(mainContains(main("3 of 12 spots left"), "Spots left", true), false);
    assert.equal(mainContains(main("3 of 12 spots left"), "Spots left"), true);
  });

  test("does not assume inline elements keep whitespace", () => {
    // `<span>Join</span><span>our next night</span>` under Solid: no whitespace between them.
    const joined = {
      innerText: "Joinour next night",
      segments: ["Join", "our next night"],
      hrefs: [],
    };
    assert.equal(mainContains(joined, "Join our next night"), true);
    // `£5<span>.20</span>` is one number on screen and two text nodes.
    const split = { innerText: "Loaf £5.20", segments: ["Loaf £5", ".20"], hrefs: [] };
    assert.equal(mainContains(split, "5.20"), true);
    // A line break is whitespace.
    assert.equal(mainContains(main("Join our\nnext  night"), "Join our next night"), true);
    assert.equal(mainContains(main("Join our next"), "Join our next night"), false);
  });

  test("a link matches by path, and by query only when the check names one", () => {
    const hrefs = ["/stories/canal-wildlife?from=home", "https://elsewhere.test/x", "::bad::"];
    assert.equal(hasLinkToPath(hrefs, "/stories/canal-wildlife"), true);
    assert.equal(hasLinkToPath(hrefs, "/stories/canal-wildlife?from=home"), true);
    assert.equal(hasLinkToPath(hrefs, "/stories/canal-wildlife?from=away"), false);
    assert.equal(hasLinkToPath(hrefs, "/x"), false);
  });
});

describe("assertions", () => {
  const page = { status: 200, main: main("Brookwatch", ["/stories/canal-wildlife"]) };

  test("generalise the moved-story check", () => {
    const { editorial } = briefs;
    const [{ assertions }] = editorial.followUps;
    const [from, to] = assertions;
    const moved = {
      [from.path]: { status: 200, main: main("Waterways") },
      [to.path]: page,
    };
    assert.deepEqual(
      assertions.map((assertion) => evaluateAssertion(assertion, moved[assertion.path]).passed),
      [true, true],
    );
    const stillThere = { status: 200, main: main("Waterways", ["/stories/canal-wildlife"]) };
    assert.equal(evaluateAssertion(from, stillThere).passed, false);
    assert.equal(evaluateAssertion(editorial.buildAssertions[0], stillThere).passed, true);
    // Sweep10 hand-written.editorial: a section page that lists every story fails the build.
    const birds = editorial.buildAssertions[1];
    assert.equal(evaluateAssertion(birds, stillThere).passed, false);
    assert.equal(evaluateAssertion(birds, { status: 200, main: main("Birds") }).passed, true);
  });

  test("text can be required or absent", () => {
    assert.equal(evaluateAssertion({ path: "/", contains: "Brookwatch" }, page).passed, true);
    assert.equal(evaluateAssertion({ path: "/", contains: "Birds" }, page).passed, false);
    assert.equal(
      evaluateAssertion({ path: "/", contains: "Birds", absent: true }, page).passed,
      true,
    );
  });

  test("a page with no main proves nothing, and an error page fails", () => {
    const assertion = { path: "/", contains: "x", absent: true };
    assert.equal(evaluateAssertion(assertion, undefined).passed, null);
    assert.equal(evaluateAssertion(assertion, { status: 200, main: null }).passed, null);
    assert.equal(evaluateAssertion(assertion, { status: 404, main: null }).passed, false);
  });
});

describe("turn accounting", () => {
  const event = (value) => ({ kind: "event", event: value });

  test("adds up steps, tokens and tools from Pi's events", () => {
    const turn = createTurn("build", 0);
    const open = new Map();
    const usage = { input: 10, output: 5, cacheRead: 2, cacheWrite: 1, cost: { total: 0.5 } };
    for (const [at, frame] of [
      [0, event({ type: "message_end", message: { role: "user" } })],
      [
        1,
        event({
          type: "message_end",
          message: { role: "assistant", usage, stopReason: "toolUse" },
        }),
      ],
      [2, event({ type: "tool_execution_start", toolCallId: "a", toolName: "source_edit" })],
      [
        7,
        event({
          type: "tool_execution_end",
          toolCallId: "a",
          toolName: "source_edit",
          isError: true,
        }),
      ],
      [
        8,
        event({ type: "message_end", message: { role: "assistant", usage, stopReason: "stop" } }),
      ],
    ]) {
      applyFrameToTurn(turn, frame, at, open);
    }
    assert.equal(turn.lastStopReason, "stop");
    assert.deepEqual(
      summarizeTurns([
        { ...turn, outcome: "finished", wallMs: 100 },
        { ...turn, outcome: "error", wallMs: 1 },
      ]),
      {
        turns: 2,
        byOutcome: { finished: 1, error: 1 },
        wallMs: 101,
        steps: 4,
        tokens: { input: 40, cacheRead: 8, cacheWrite: 4, output: 20 },
        costTotal: 2,
        toolCalls: 2,
        toolFailures: 2,
        toolMs: 10,
      },
    );
  });

  test("separates catalog operations from source edits", () => {
    const counters = createCounters();
    for (const [toolName, args] of [
      ["template_search", {}],
      ["apply_patch", {}],
      ["source_edit", {}],
      [
        "application_write",
        {
          operations: [
            { kind: "instance.create" },
            { kind: "assembly.create" },
            { kind: "recipe.expand" },
            { kind: "jsx.content.set" },
          ],
        },
      ],
    ]) {
      countFrame(
        counters,
        event({ type: "tool_execution_start", toolCallId: "x", toolName, args }),
      );
    }
    assert.equal(counters.templateReads, 1);
    assert.equal(counters.catalogOperations, 3);
    assert.equal(counters.sourceEdits, 2);
    assert.equal(counters.applicationEdits, 1);
    assert.equal(counters.mutationAttempts, 3);
    assert.equal(counters.toolCalls, 4);
  });

  test("counts refused mutations and a histogram of diagnostics", () => {
    const counters = createCounters();
    const result = (value) => ({
      content: [{ type: "text", text: JSON.stringify(value) }],
      details: value,
    });
    const end = (toolName, value, isError = false) =>
      countFrame(counters, event({ type: "tool_execution_end", toolName, isError, result: value }));
    end(
      "source_edit",
      result({ status: "refused", diagnostics: [{ code: "KST_FUEL_EXHAUSTED" }] }),
    );
    end("source_edit", result({ status: "saved" }));
    end(
      "source_edit",
      result({ status: "drafted", diagnostics: [{ code: "KST_FUEL_EXHAUSTED" }] }),
    );
    end("application_write", result({ status: "confirmation-required" }));
    end(
      "apply_patch",
      { content: [{ type: "text", text: "KST_SOURCE_REQUEST_INVALID: bad arguments" }] },
      true,
    );
    // A read that failed is no refused mutation, though its code still counts.
    end(
      "source_read",
      { content: [{ type: "text", text: "KST_STORAGE_QUOTA_EXCEEDED nope" }] },
      true,
    );
    countFrame(counters, {
      kind: "action",
      action: {
        type: "notice",
        notice: { kind: "command-refused", diagnostic: { code: "KST_HELM_COMMAND_REFUSED" } },
      },
    });
    assert.equal(counters.refusedMutations, 2);
    assert.equal(counters.draftedMutations, 1);
    assert.equal(counters.confirmationsRequired, 1);
    assert.deepEqual(counters.diagnostics, {
      KST_FUEL_EXHAUSTED: 2,
      KST_STORAGE_QUOTA_EXCEEDED: 1,
      KST_HELM_COMMAND_REFUSED: 1,
      KST_SOURCE_REQUEST_INVALID: 1,
    });
    assert.equal(toolResultStatus({ content: [{ type: "text", text: "not json" }] }), undefined);
  });

  test("diagnostics count structured codes, not codes mentioned in read text", () => {
    const counters = createCounters();
    const end = (toolName, text, details) =>
      countFrame(
        counters,
        event({
          type: "tool_execution_end",
          toolName,
          isError: false,
          result: { content: [{ type: "text", text }], details },
        }),
      );
    end("get_guidance", "A refusal carries KST_FUEL_EXHAUSTED.", { topic: "x" });
    end(
      "get_guidance",
      JSON.stringify({ diagnostics: [{ code: "KST_GUIDANCE_TOPIC_NOT_FOUND" }] }),
    );
    end("template_read", "See KST_STORAGE_QUOTA_EXCEEDED in the template.");
    end("source_read", "// throws KST_STORAGE_QUOTA_EXCEEDED");
    end("source_edit", JSON.stringify({ status: "refused", diagnostics: [{ code: "KST_A" }] }));
    end(
      "source_edit",
      JSON.stringify({
        rendered: { pages: [{ failures: [{ cause: "KST_PREVIEW_BLOCKS_DATA_ACCESS" }] }] },
      }),
    );
    end(
      "explain_diagnostic",
      JSON.stringify({ outcome: "served", value: { code: "KST_EXPLAINED", cause: "KST_ALSO" } }),
    );
    end(
      "explain_diagnostic",
      JSON.stringify({ outcome: "refused", diagnostics: [{ code: "KST_UNKNOWN_CODE" }] }),
    );
    assert.deepEqual(counters.diagnostics, {
      KST_GUIDANCE_TOPIC_NOT_FOUND: 1,
      KST_A: 1,
      KST_PREVIEW_BLOCKS_DATA_ACCESS: 1,
      KST_UNKNOWN_CODE: 1,
    });
  });

  test("observations record the route and text of an app result", () => {
    const counters = createCounters();
    countFrame(
      counters,
      event({
        type: "tool_execution_end",
        toolName: "app_observe",
        isError: false,
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                outcome: "ok",
                page: { route: "/hidden?x=1", text: ["Hello", "Next in line"] },
              }),
            },
          ],
        },
      }),
    );
    assert.deepEqual(counters.observations, [
      { route: "/hidden?x=1", text: "Hello\nNext in line" },
    ]);
    assert.deepEqual(observedPaths(counters.observations, "Next in line"), ["/hidden"]);
    assert.deepEqual(observedPaths(counters.observations, "Absent"), []);
    assert.deepEqual(observedPaths(counters.observations, undefined), []);
  });
});

test("a recorded frame keeps its fields and gains its receive time", () => {
  const frame = { kind: "event", incarnation: 1, seq: 7, event: { type: "toolcall_delta" } };
  const line = frameLine(frame, 1234.5);
  assert.ok(line.endsWith("\n"));
  assert.equal(line.indexOf("\n"), line.length - 1);
  assert.deepEqual(JSON.parse(line), { ...frame, atMs: 1234.5 });
  assert.equal("atMs" in frame, false);
});

describe("the page open during a turn", () => {
  const fakeContext = (
    log,
    { gotoFails = false, linkFails = false, clientId = "pbc1_page" } = {},
  ) => ({
    addCookies: async (cookies) => {
      log.push(["cookies", cookies]);
    },
    addInitScript: async (script, argument) => {
      log.push(["init", script, argument]);
    },
    newPage: async () => ({
      goto: async (url, options) => {
        log.push(["goto", url, options]);
        if (gotoFails) throw new Error("net::ERR_CONNECTION_REFUSED");
      },
      waitForSelector: async (selector, options) => {
        log.push(["link", selector, options]);
        if (linkFails) throw new Error(`waiting for ${selector} timed out`);
      },
      // The document's client id attribute, read as the page's script would.
      evaluate: async (script, argument) => {
        log.push(["client", argument]);
        const previous = globalThis.document;
        globalThis.document = {
          documentElement: {
            getAttribute: (name) => (name === "data-project-client" ? clientId : null),
          },
        };
        try {
          return script(argument);
        } finally {
          if (previous === undefined) delete globalThis.document;
          else globalThis.document = previous;
        }
      },
    }),
    close: async () => {
      log.push(["close"]);
    },
  });

  test("selects the conversation before the page loads, and closes with the turn", async () => {
    const log = [];
    const browser = { newContext: async () => fakeContext(log) };
    const page = await openHelmPage(browser, {
      baseUrl: "http://app.test/",
      conversationId: "conv 1",
    });
    assert.deepEqual(
      log.map((entry) => entry[0]),
      ["init", "goto", "link", "client"],
    );
    // The message is sent as the document once its Helm link is open, its carrier with it.
    assert.equal(log[2][1], '[data-helm-panel][data-link="open"]');
    assert.equal(page.clientId, "pbc1_page");
    assert.deepEqual(log[0][2], [SELECTED_SESSION_KEY, "conv 1"]);
    assert.equal(log[1][1], "http://app.test/");
    // The init script writes the bare id into the page's sessionStorage, where Helm reads it.
    const written = [];
    const previous = globalThis.sessionStorage;
    globalThis.sessionStorage = { setItem: (key, value) => written.push([key, value]) };
    try {
      log[0][1](log[0][2]);
    } finally {
      if (previous === undefined) delete globalThis.sessionStorage;
      else globalThis.sessionStorage = previous;
    }
    assert.deepEqual(written, [["karst.helm.selected-session.v1", "conv 1"]]);
    await page.close();
    assert.equal(log.at(-1)[0], "close");
  });

  test("with accounts on, the page carries the admin session before it loads", async () => {
    const log = [];
    const browser = { newContext: async () => fakeContext(log) };
    const page = await openHelmPage(browser, {
      baseUrl: "http://app.test/",
      conversationId: "c",
      cookies: [{ name: "karst-0123456789ab.session_token", value: "s1" }],
    });
    // With auth enabled only an author's or admin's document carries Helm.
    assert.deepEqual(log[0], [
      "cookies",
      [{ name: "karst-0123456789ab.session_token", value: "s1", url: "http://app.test/" }],
    ]);
    assert.deepEqual(
      log.map((entry) => entry[0]),
      ["cookies", "init", "goto", "link", "client"],
    );
    await page.close();
  });

  test("a page that will not load closes its context and fails the trial's send", async () => {
    const log = [];
    const browser = { newContext: async () => fakeContext(log, { gotoFails: true }) };
    await assert.rejects(
      openHelmPage(browser, { baseUrl: "http://app.test/", conversationId: "c" }),
      /ERR_CONNECTION_REFUSED/u,
    );
    assert.equal(log.at(-1)[0], "close");
  });

  for (const { name, options, error } of [
    { name: "whose Helm never links", options: { linkFails: true }, error: /timed out/u },
    {
      name: "with no client id",
      options: { clientId: null },
      error: /carries no data-project-client/u,
    },
  ]) {
    test(`a page ${name} closes its context and fails the trial's send`, async () => {
      const log = [];
      const browser = { newContext: async () => fakeContext(log, options) };
      await assert.rejects(
        openHelmPage(browser, { baseUrl: "http://app.test/", conversationId: "c" }),
        error,
      );
      assert.equal(log.at(-1)[0], "close");
    });
  }
});

describe("verdict", () => {
  const round = (overrides = {}) => ({
    success: true,
    expectFoundOn: {},
    truncation: null,
    unreadablePaths: [],
    assertions: [],
    ...overrides,
  });
  /** A round's `expectFoundOn`: `label` found on `paths` (default `5.20` on `/`). */
  const at = (paths = ["/"], label = "5.20") => ({ expectFoundOn: { [label]: paths } });
  const finished = { outcome: "finished" };
  const brief = { followUps: [{ prompt: "Make it 5.20.", expect: "5.20" }] };
  /** A follow-up step's record, as the trial writes it. */
  const followed = (followRound, extra = {}) => ({
    turn: finished,
    round: followRound,
    servedLatest: true,
    revisions: 1,
    dataConfirmations: 0,
    ...extra,
  });
  const verdict = (buildRound, followRound, followTurn = finished) =>
    trialVerdict({
      brief,
      build: { turn: finished, round: buildRound, servedLatest: true },
      followUps: [followed(followRound, { turn: followTurn })],
    });

  test("landed distinguishes proof, absence and proving nothing", () => {
    const found = round(at(["/menu"]));
    assert.equal(landedState("5.20", round(), found), true);
    assert.equal(landedState("5.20", round(), round()), false);
    assert.equal(landedState("5.20", found, found), null);
    assert.equal(landedState("5.20", round(), round({ truncation: { reason: "x" } })), null);
    assert.equal(landedState("5.20", round(), round({ unreadablePaths: ["/"] })), null);
    assert.equal(landedState("", round(), round()), undefined);
    // Each label is looked up on its own: another step's label proves nothing for this one.
    assert.equal(landedState("5.20", round(), round(at(["/"], "Other"))), false);
  });

  test("text already there before the edit is inconclusive, never ok", () => {
    const found = round(at(["/menu"]));
    const result = verdict(found, found);
    assert.equal(result.status, "inconclusive");
    assert.deepEqual(result.landed, [null]);
    assert.match(result.reason, /already in main/u);
  });

  test("ok needs the text to be new, and fails when it never lands", () => {
    assert.equal(verdict(round(), round(at())).status, "ok");
    const missing = verdict(round(), round());
    assert.equal(missing.status, "failed");
    assert.match(missing.reason, /No page's main contains "5\.20"/u);
  });

  test("a failure names an observed path the crawl never reached", () => {
    const crawled = round({ checkedPaths: ["/"], pages: { "/": {} } });
    const text = followUpFailure({
      round: crawled,
      landed: false,
      expected: "Free slots",
      name: "follow-up 3",
      observedOn: ["/hidden"],
    });
    assert.match(text, /No page's main contains "Free slots" after follow-up 3\./u);
    assert.match(text, /showed it on \/hidden, which is unreachable from \//u);
    // A path the crawl did reach, or none observed, leaves the plain reason.
    const plain = { round: crawled, landed: false, expected: "x", name: "n" };
    assert.doesNotMatch(followUpFailure({ ...plain, observedOn: ["/"] }), /unreachable/u);
    assert.doesNotMatch(followUpFailure(plain), /unreachable/u);
    // The crawl's paths may carry a query; the observed path is bare.
    const queried = round({ checkedPaths: ["/", "/hidden?tag=a"] });
    assert.doesNotMatch(
      followUpFailure({ ...plain, round: queried, observedOn: ["/hidden"] }),
      /unreachable/u,
    );
    // A cut crawl may only have stopped early.
    const cut = round({ checkedPaths: ["/"], truncation: { reason: "x" } });
    assert.match(
      followUpFailure({ ...plain, round: cut, observedOn: ["/hidden"] }),
      /which the crawl did not reach\./u,
    );
  });

  test("failure text names no brief's content", () => {
    const text = followUpFailure({
      round: round(),
      landed: true,
      expected: "x",
      assertions: [{ path: "/a", contains: "b", passed: false }],
    });
    assert.equal(text, 'After the follow-up, /a must have text "b" in main.');
    assert.equal(followUpFailure({ round: round(), landed: null }), undefined);
    assert.equal(followUpFailure({ round: round(), landed: undefined }), undefined);
    assert.match(
      followUpFailure({ round: round({ success: false }), landed: true }),
      /audit failed/u,
    );
    assert.equal(
      followUpFailure({
        round: round({ success: false, issues: [{ path: "/", reason: "not-found" }] }),
        landed: true,
        expected: "x",
        name: "follow-up 2",
      }),
      "The site audit failed after follow-up 2: / not-found.",
    );
    // Run 20261127T131321246Z-ee94d6: a follow-up that lost the home page fails the trial.
    const lost = verdict(
      round(),
      round({ success: false, issues: [{ path: "/", reason: "not-found" }] }),
    );
    assert.deepEqual(
      [lost.status, lost.reason],
      ["failed", "The site audit failed after the follow-up: / not-found."],
    );
  });

  test("a turn the provider broke is inconclusive; one out of budget failed", () => {
    const found = round(at());
    assert.equal(verdict(round(), found, { outcome: "error" }).status, "inconclusive");
    assert.equal(verdict(round(), found, { outcome: "session-ended" }).status, "inconclusive");
    assert.equal(verdict(round(), found, { outcome: "budget-exceeded" }).status, "failed");
    assert.equal(verdict(round(), found, { outcome: "deadline" }).status, "failed");
  });

  test("a step's continuations decide it when they end out of budget or out of time", () => {
    const found = round(at());
    const step = (...continuations) =>
      trialVerdict({
        brief,
        build: { turn: finished, round: round(), servedLatest: true },
        followUps: [followed(found, { continuations })],
      });
    const next = (outcome, extra = {}) => ({ kind: "continuation", outcome, ...extra });
    assert.equal(step(next("finished"), next("not-started", { error: "no-auth" })).status, "ok");
    const over = step(next("finished"), next("budget-exceeded"));
    assert.equal(over.status, "failed");
    assert.match(over.reason, /follow-up step's continuation turn ended as budget-exceeded/u);
    assert.equal(step(next("session-ended")).status, "inconclusive");
    const unseen = step(next("finished", { decision: "not-seen" }));
    assert.equal(unseen.status, "inconclusive");
    assert.match(unseen.reason, /decision-not-seen/u);
  });

  test("a turn a guard stopped leaves its step to the stopped-call continuation after it", () => {
    const found = round(at());
    const build = (turn, ...continuations) =>
      trialVerdict({
        brief,
        build: { turn, continuations, round: round(), servedLatest: true },
        followUps: [followed(found)],
      });
    const aborted = { kind: "build", outcome: "aborted", decision: "starting" };
    const resumed = (outcome) => ({
      kind: "continuation",
      outcome,
      details: { kind: "stopped-call", count: 1, limit: 3 },
    });
    assert.equal(build(aborted, resumed("finished")).status, "ok");
    const again = build(aborted, resumed("aborted"));
    assert.equal(again.status, "failed");
    assert.match(again.reason, /build step's continuation turn ended as aborted/u);
    // A continuation of any other kind leaves the aborted turn to decide.
    const plan = { ...resumed("finished"), details: { kind: "plan", count: 1, limit: 3 } };
    assert.match(build(aborted, plan).reason, /The build turn ended as aborted/u);
  });

  test("assertions decide, and an unreadable one is inconclusive", () => {
    const found = at();
    const failing = [{ path: "/", contains: "x", passed: false }];
    const unknown = [{ path: "/", contains: "x", passed: null }];
    assert.equal(verdict(round(), round({ ...found, assertions: failing })).status, "failed");
    assert.equal(verdict(round(), round({ ...found, assertions: unknown })).status, "inconclusive");
    assert.equal(verdict(round({ assertions: failing }), round(found)).status, "failed");
  });

  test("a revision not served is inconclusive", () => {
    const result = trialVerdict({
      brief,
      build: { turn: finished, round: round(), servedLatest: true },
      followUps: [followed(round(at()), { servedLatest: false })],
    });
    assert.equal(result.status, "inconclusive");
  });

  test("a brief's seeds must be database rows: text alone fails, unread rows are inconclusive", () => {
    // The page shows the seed and the follow-up landed; only the rows differ.
    const seeded = (seedRows) =>
      trialVerdict({
        brief: { ...brief, seeds: ["Priya Natarajan"] },
        build: { turn: finished, round: round(), servedLatest: true },
        followUps: [followed(round(at()))],
        ...(seedRows === undefined ? {} : { seedRows }),
      });
    const literal = seeded(false);
    assert.equal(literal.status, "failed");
    assert.equal(
      literal.reason,
      'The database\'s app rows do not hold every seed: "Priya Natarajan".',
    );
    assert.deepEqual(literal.landed, [true]);
    assert.deepEqual(seeded(true), { status: "ok", reason: null, landed: [true] });
    for (const unread of [null, undefined]) {
      const result = seeded(unread);
      assert.equal(result.status, "inconclusive");
      assert.match(result.reason, /database was not read/u);
    }
    // A brief with no seeds reads no rows.
    assert.equal(verdict(round(), round(at())).status, "ok");
  });

  test("a follow-up that saved no revision fails, even when its text is in main", () => {
    // Run 20261126T111918968Z-803944, default.tracker.1: every follow-up write was refused, yet a
    // page's main showed "Insurance value"; only the revision count shows nothing was saved.
    const saved = (revisions, dataConfirmations = 0) =>
      trialVerdict({
        brief,
        build: { turn: finished, round: round(), servedLatest: true },
        followUps: [followed(round(at()), { revisions, dataConfirmations })],
      });
    assert.deepEqual(saved(0), {
      status: "failed",
      reason: "The follow-up saved no revision: the gate accepted none after it was sent.",
      landed: [true],
    });
    assert.equal(saved(1).status, "ok");
    // A confirmed held data change saves no revision and stands in for one.
    assert.equal(saved(0, 1).status, "ok");
    for (const uncounted of [null, undefined]) {
      const result = saved(uncounted);
      assert.equal(result.status, "inconclusive");
      assert.match(result.reason, /revisions were not counted/u);
    }
    // A turn that did not finish keeps its own reason.
    const broken = trialVerdict({
      brief,
      build: { turn: finished, round: round(), servedLatest: true },
      followUps: [followed(round(), { turn: { outcome: "budget-exceeded" }, revisions: 0 })],
    });
    assert.match(broken.reason, /ended as budget-exceeded/u);
  });

  test("a follow-up that saved no revision is inconclusive when its text was there before it", () => {
    // Run 20261127T181832856Z-08d49a, hand-written.plant-watering.1: the build already showed
    // "Watered today", the model said so and saved nothing; that proves neither ok nor failed.
    const result = trialVerdict({
      brief,
      build: { turn: finished, round: round(at()), servedLatest: true },
      followUps: [followed(round(at()), { revisions: 0 })],
    });
    assert.deepEqual(result, {
      status: "inconclusive",
      reason: `The follow-up saved no revision, and "${brief.followUps[0].expect}" was already in main before it was sent.`,
      landed: [null],
    });
    // A failed assertion of the round still fails it.
    const asserted = trialVerdict({
      brief,
      build: { turn: finished, round: round(at()), servedLatest: true },
      followUps: [
        followed(round({ ...at(), assertions: [{ path: "/a", contains: "b", passed: false }] }), {
          revisions: 0,
        }),
      ],
    });
    assert.equal(asserted.status, "failed");
  });

  test("nothing to check is inconclusive", () => {
    const result = trialVerdict({
      brief: { followUps: [{ prompt: "p", expect: "" }] },
      build: { turn: finished, round: round(), servedLatest: true },
      followUps: [followed(round())],
    });
    assert.equal(result.status, "inconclusive");
  });

  describe("several follow-ups", () => {
    const steps = {
      followUps: [
        { prompt: 'Add "Unfilled only".', expect: "Unfilled only" },
        { prompt: 'Rename it "Reception".', expect: "Reception", confirmData: true },
      ],
    };
    const first = (extra = {}) => round(at(["/"], "Unfilled only"), extra);
    const both = round({
      expectFoundOn: { "Unfilled only": ["/"], Reception: ["/volunteers"] },
    });
    const run = (followUps, extra = {}) =>
      trialVerdict({
        brief: { ...steps, ...extra },
        build: { turn: finished, round: round(), servedLatest: true },
        followUps,
      });

    test("ok needs every step to land, each label new against the round before its step", () => {
      const result = run([followed(round(at(["/"], "Unfilled only"))), followed(both)]);
      assert.deepEqual(result, { status: "ok", reason: null, landed: [true, true] });
    });

    test("a step's label already there after the step before it is inconclusive", () => {
      const early = round({
        expectFoundOn: { "Unfilled only": ["/"], Reception: ["/volunteers"] },
      });
      const result = run([followed(early), followed(both)]);
      assert.equal(result.status, "inconclusive");
      assert.deepEqual(result.landed, [true, null]);
      assert.match(result.reason, /"Reception" was already in main/u);
    });

    test("a later step that fails decides the trial, named by its number", () => {
      const result = run([followed(first()), followed(round(at(["/"], "Unfilled only")))]);
      assert.equal(result.status, "failed");
      assert.equal(result.reason, `No page's main contains "Reception" after follow-up 2.`);
      assert.deepEqual(result.landed, [true, false]);
      const unsaved = run([followed(first()), followed(both, { revisions: 0 })]);
      assert.equal(
        unsaved.reason,
        "Follow-up 2 saved no revision: the gate accepted none after it was sent.",
      );
      // Its own confirmed data change stands in for its revision; the first step's does not.
      const confirmed = run([
        followed(first(), { dataConfirmations: 1 }),
        followed(both, { revisions: 0, dataConfirmations: 1 }),
      ]);
      assert.equal(confirmed.status, "ok", confirmed.reason);
      const elsewhere = run([
        followed(first(), { dataConfirmations: 1 }),
        followed(both, { revisions: 0 }),
      ]);
      assert.equal(elsewhere.status, "failed");
    });

    test("a step that did not run leaves the trial inconclusive; seeds are read after the last", () => {
      const missing = run([followed(first())]);
      assert.equal(missing.status, "inconclusive");
      assert.equal(missing.reason, "Follow-up 2 did not run.");
      const failedFirst = run([followed(round())]);
      assert.equal(failedFirst.status, "failed");
      assert.match(failedFirst.reason, /"Unfilled only" after follow-up 1/u);
      const seeded = trialVerdict({
        brief: { ...steps, seeds: ["Priya Shah"] },
        build: { turn: finished, round: round(), servedLatest: true },
        followUps: [followed(first()), followed(both)],
        seedRows: false,
      });
      assert.equal(seeded.status, "failed");
      assert.match(seeded.reason, /do not hold every seed/u);
    });

    test("a step's own assertions and turn decide it", () => {
      const failing = round({
        ...both,
        assertions: [{ path: "/print", contains: "Rota", passed: false }],
      });
      const asserted = run([followed(first()), followed(failing)]);
      assert.equal(asserted.reason, 'After follow-up 2, /print must have text "Rota" in main.');
      const over = run([
        followed(first()),
        followed(both, { continuations: [{ kind: "continuation", outcome: "deadline" }] }),
      ]);
      assert.match(over.reason, /^The follow-up 2 step's continuation turn ended as deadline/u);
    });
  });

  test("invalid and not-run trials are counted apart from the verdicts", () => {
    const statuses = ["ok", "invalid", "failed", "ok", "inconclusive", "invalid", "not-run"];
    assert.deepEqual(countStatuses(statuses.map((status) => ({ status }))), {
      ok: 2,
      failed: 1,
      inconclusive: 1,
      invalid: 2,
      "not-run": 1,
    });
  });
});

describe("crawl", () => {
  const html = (links = []) =>
    `<html><body><main>content</main>${links.map((link) => `<a href="${link}">x</a>`).join("")}</body></html>`;
  const page = (body, init = {}) =>
    new Response(body, { headers: { "content-type": "text/html" }, ...init });
  const site = (routes) => async (path) => {
    const route = routes[path];
    if (route === undefined) throw new Error(`unrouted ${path}`);
    return typeof route === "function" ? route() : page(route);
  };

  test("follows same-origin links once and skips Karst's own routes", async () => {
    const result = await auditSite(
      site({
        "/": html([
          "/a",
          "/a#top",
          "/b?x=1",
          "/__karst/project",
          "https://elsewhere.test/",
          "mailto:a@b.c",
        ]),
        "/a": html(["/", "http://127.0.0.1:1/b?x=1"]),
        "/b?x=1": html(),
      }),
      { sameSiteOrigins: ["http://127.0.0.1:1"] },
    );
    assert.deepEqual(result.checkedPaths, ["/", "/a", "/b?x=1"]);
    assert.equal(result.success, true);
    assert.equal(result.truncation, null);
  });

  test("a limit truncates the crawl instead of failing the app", async () => {
    const result = await auditSite(
      site({ "/": html(["/a", "/b", "/c"]), "/a": html(), "/b": html(), "/c": html() }),
      { maxRoutes: 2 },
    );
    assert.equal(result.success, true);
    assert.equal(result.truncation.reason, "request-limit-exceeded");
    assert.deepEqual(result.checkedPaths, ["/", "/a"]);
  });

  test("keeps upstream's issue reasons", async () => {
    const reasons = async (routes) =>
      (await auditSite(site(routes))).issues.map((issue) => issue.reason);
    assert.deepEqual(await reasons({ "/": () => page("x", { status: 500 }) }), ["http-status"]);
    assert.deepEqual(await reasons({ "/": "" }), ["empty-html"]);
    assert.deepEqual(await reasons({ "/": "<html><body><main></main></body></html>" }), [
      "truncated-html",
    ]);
    assert.deepEqual(await reasons({ "/": `${html()}<p>trailing` }), ["truncated-html"]);
    assert.deepEqual(
      await reasons({
        "/": () => new Response("{}", { headers: { "content-type": "application/json" } }),
      }),
      ["non-html-root"],
    );
    assert.deepEqual(await reasons({}), ["request-failed"]);
    const redirect = (location) => () =>
      new Response(null, { status: 302, headers: location ? { location } : {} });
    assert.deepEqual(await reasons({ "/": redirect() }), ["redirect-missing-location"]);
    assert.deepEqual(await reasons({ "/": redirect("/a"), "/a": redirect("/") }), [
      "redirect-loop",
    ]);
    assert.deepEqual(await reasons({ "/": redirect("https://elsewhere.test/") }), []);
    const large = await auditSite(site({ "/": html() }), { maxHtmlBytes: 4 });
    assert.equal(large.issues[0].reason, "html-too-large");
  });

  test("stops at the trial's deadline without failing the app", async () => {
    const result = await auditSite(site({}), { signal: AbortSignal.abort() });
    assert.equal(result.truncation.reason, "aborted");
    assert.equal(result.success, true);
  });
});

/**
 * A browser whose documents hold what a real page would: a CSR shell a plain fetch would see is
 * never read here, and every read goes through the page. `routes` maps a path to
 * `{main, chrome?, status?, contentType?, url?}`; `chrome` is the document text outside main.
 */
function fakeBrowser(routes) {
  const state = { contexts: 0, shots: [], viewports: [], closed: 0, gotos: [], storage: [] };
  return {
    state,
    async newContext() {
      state.contexts += 1;
      return {
        // Runs the script once over a stub `sessionStorage`, recording what it writes.
        async addInitScript(script, arg) {
          const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
          Object.defineProperty(globalThis, "sessionStorage", {
            configurable: true,
            value: { setItem: (key, value) => state.storage.push([key, value]) },
          });
          try {
            script(arg);
          } finally {
            if (original === undefined) delete globalThis.sessionStorage;
            else Object.defineProperty(globalThis, "sessionStorage", original);
          }
        },
        async newPage() {
          let current;
          let at = "http://app.test/";
          const listeners = {};
          return {
            on: (name, listener) => {
              listeners[name] = listener;
            },
            goto: async (url) => {
              const path = `${new URL(url).pathname}${new URL(url).search}`;
              state.gotos.push(path);
              current = routes[path];
              if (current === undefined) throw new Error(`net::ERR_FAILED ${path}`);
              if (current.throws) throw new Error(current.throws);
              at = current.url ?? url;
              if (current.pageError) listeners.pageerror?.(new Error(current.pageError));
              if (current.consoleError) {
                listeners.console?.({ type: () => "error", text: () => current.consoleError });
              }
              return {
                status: () => current.status ?? 200,
                headers: () => ({
                  "content-type": current.contentType ?? "text/html; charset=utf-8",
                }),
              };
            },
            url: () => at,
            evaluate: async (fn) => {
              if (fn === readMainTextInPage) {
                return current.notFound ? "Page not found" : (current.main?.innerText ?? null);
              }
              assert.equal(fn, readRenderedPage);
              const links = (current.links ?? []).map((link) => `<a href="${link}">x</a>`).join("");
              return {
                html: `<!doctype html><html><body>${current.chrome ?? ""}<main>${current.main?.innerText ?? ""}</main>${links}</body></html>`,
                main: current.main ?? null,
                componentErrors: current.componentErrors ?? [],
                notFound: current.notFound ?? false,
              };
            },
            setViewportSize: async (viewport) => {
              state.viewports.push(viewport.width);
            },
            screenshot: async (options) => {
              state.shots.push(options);
            },
          };
        },
        async close() {
          state.closed += 1;
        },
      };
    },
  };
}

/** Runs `read` over a stub `document` whose `querySelectorAll` answers from `bySelector`. */
function withDocument(bySelector, read) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      querySelectorAll: (selector) => bySelector[selector] ?? [],
      documentElement: {
        cloneNode: () => ({ querySelectorAll: () => [], outerHTML: "<html></html>" }),
      },
    },
  });
  try {
    return read();
  } finally {
    if (original === undefined) delete globalThis.document;
    else Object.defineProperty(globalThis, "document", original);
  }
}

/** A stub element; `inHelm` makes `closest` find Helm around it. */
const stubElement = ({ innerText = "", inHelm = false, busy = false } = {}) => ({
  innerText,
  closest: () => (inHelm ? {} : null),
  querySelector: (selector) => (busy && selector === '[aria-busy="true"]' ? {} : null),
});

test("main text reads as unsettled while main holds a busy region", () => {
  const text = "Classes\nLoading...";
  const read = (busy) =>
    withDocument({ main: [stubElement({ innerText: text, busy })] }, () =>
      readMainTextInPage("[data-helm-shell]"),
    );
  assert.equal(read(true), null);
  assert.equal(read(false), text);
});

// Run 20261127T131321246Z-ee94d6, templates-first.tool-library.1: after the follow-up `/` showed
// Karst's "Page not found" and no `<main>`; the main-text wait ran to its timeout and the page read
// as unreadable, so the trial scored inconclusive.
test("Karst's not-found page outside Helm settles the main-text wait and reads as not-found", () => {
  const text = "Page not found\nNo page is served at /.";
  const page = { "[data-karst-not-found]": [stubElement({ innerText: text })] };
  assert.equal(
    withDocument(page, () => readMainTextInPage("[data-helm-shell]")),
    text,
  );
  assert.equal(withDocument(page, () => readRenderedPage("[data-helm-shell]")).notFound, true);
  const inHelm = { "[data-karst-not-found]": [stubElement({ innerText: text, inHelm: true })] };
  assert.equal(
    withDocument(inHelm, () => readMainTextInPage("[data-helm-shell]")),
    null,
  );
  assert.equal(withDocument(inHelm, () => readRenderedPage("[data-helm-shell]")).notFound, false);
});

// Run 20261129T101713804Z-44d6bd, hand-written.volunteer-rota.1: "Priya Shah" was on /volunteers
// only as an inline-edit `<input value>`, so the text read missed it and "must have text" failed.
test("the page reading adds the values of visible text-like inputs, textareas and selects, once", () => {
  const control = (tagName, fields, visible = true) => ({
    tagName,
    ...fields,
    checkVisibility: () => visible,
  });
  const controls = [
    control("INPUT", { type: "text", value: "Priya Shah" }),
    control("INPUT", { type: "email", value: " priya@example.com " }),
    control("INPUT", { type: "text", value: "Hidden by CSS" }, false),
    control("INPUT", { type: "text", value: "" }),
    // The DOM reads an input with no type attribute as type "text".
    control("INPUT", { type: "text", value: "Untyped" }),
    ...["search", "tel", "url", "number"].map((type) => control("INPUT", { type, value: type })),
    ...[
      "hidden",
      "password",
      "checkbox",
      "radio",
      "file",
      "submit",
      "button",
      "date",
      "range",
      "color",
    ].map((type) => control("INPUT", { type, value: `${type} value` })),
    control("TEXTAREA", { value: "Brings a ladder" }),
    control("SELECT", { selectedOptions: [{ text: "Morning shift" }] }),
  ];
  const textNode = (textContent, tagName = "P", inSelect = false) => ({
    textContent,
    parentElement: {
      tagName,
      closest: (selector) => (selector === "select" && inSelect ? {} : null),
      checkVisibility: () => true,
    },
  });
  const main = {
    ...stubElement({ innerText: "Volunteers" }),
    querySelectorAll: (selector) => (selector === "input,textarea,select" ? controls : []),
  };
  const globals = { NodeFilter: { SHOW_TEXT: 4 }, location: { origin: "http://x" } };
  const saved = Object.keys(globals).map((key) => [key, globalThis[key]]);
  Object.assign(globalThis, globals);
  try {
    const page = withDocument({ main: [main] }, () => {
      // A textarea's and a select's option text nodes: the control loop reads them.
      const nodes = [
        textNode("Volunteers"),
        textNode("Brings a ladder", "TEXTAREA"),
        textNode("Morning shift", "OPTION", true),
        textNode("Evening shift", "OPTION", true),
      ];
      globalThis.document.createTreeWalker = () => ({ nextNode: () => nodes.shift() ?? null });
      return readRenderedPage("[data-helm-shell]");
    });
    assert.deepEqual(page.main.segments, [
      "Volunteers",
      "Priya Shah",
      "priya@example.com",
      "Untyped",
      "search",
      "tel",
      "url",
      "number",
      "Brings a ladder",
      "Morning shift",
    ]);
    assert.equal(mainContains(page.main, "Priya Shah"), true);
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  }
});

describe("browser round", () => {
  const timing = { quietMs: 0, pollMs: 1, mainTimeoutMs: 1 };
  const audit = async (browser, options = {}) => {
    const screensDir = await mkdtemp(join(tmpdir(), "live-brief-shots-"));
    try {
      return await auditRound({
        browser,
        baseUrl: "http://app.test/",
        round: 1,
        screensDir,
        expected: ["Join our next night"],
        timing,
        ...options,
      });
    } finally {
      await rm(screensDir, { recursive: true, force: true });
    }
  };

  test("reads each page through the browser, in a fresh context per round", async () => {
    const browser = fakeBrowser({
      "/": { main: main("Join our next night"), links: ["/about"] },
      "/about": { main: main("About us") },
    });
    const round = await audit(browser);
    await audit(browser);
    assert.equal(browser.state.contexts, 2);
    assert.equal(browser.state.closed, 2);
    assert.equal(round.success, true);
    assert.deepEqual(round.checkedPaths, ["/", "/about"]);
    assert.deepEqual(round.expectFoundOn, { "Join our next night": ["/"] });
  });

  test("looks for every step's label on every page it reads", async () => {
    const browser = fakeBrowser({
      "/": { main: main("Upcoming shifts Unfilled only"), links: ["/volunteers"] },
      "/volunteers": { main: main("Name Role Shifts booked") },
      "/print": { main: main("ROTA FOR THE WEEK", []) },
    });
    const round = await audit(browser, {
      expected: ["Unfilled only", "Shifts booked", "Rota for the week"],
      assertions: [{ path: "/print", contains: "Rota for the week" }],
    });
    assert.deepEqual(round.expectFoundOn, {
      "Unfilled only": ["/"],
      "Shifts booked": ["/volunteers"],
      "Rota for the week": [],
    });
    // /print is linked from nowhere: its assertion's path is read, and only its case differs.
    assert.deepEqual(round.expectCaselessOn, {
      "Unfilled only": [],
      "Shifts booked": [],
      "Rota for the week": ["/print"],
    });
  });

  test("the false-pass trap: text outside main does not count", async () => {
    const browser = fakeBrowser({
      "/": { main: main("Tonight's sky"), chrome: "<aside>Join our next night</aside>" },
    });
    const round = await audit(browser);
    assert.deepEqual(round.expectFoundOn, { "Join our next night": [] });
  });

  test("a page error fails; a console error is only counted", async () => {
    const round = await audit(
      fakeBrowser({
        "/": { main: main("x"), pageError: "boom" },
      }),
    );
    assert.deepEqual(round.pageErrors, [{ path: "/", message: "boom" }]);
    assert.equal(round.success, false);
    const quiet = await audit(fakeBrowser({ "/": { main: main("x"), consoleError: "favicon" } }));
    assert.deepEqual(quiet.consoleErrors, [{ path: "/", message: "favicon" }]);
    assert.equal(quiet.success, true);
  });

  test("screenshots each page at both widths, up to the page bound", async () => {
    const browser = fakeBrowser({ "/": { main: main("x") } });
    const round = await audit(browser);
    assert.deepEqual(browser.state.viewports, [1280, 390, 1280]);
    assert.ok(round.pages["/"].screenshots[0].endsWith("round-1-01-root-1280.png"));
    assert.ok(round.pages["/"].screenshots[1].endsWith("round-1-01-root-390.png"));
  });

  test("screenshots show the whole app with Helm closed and hidden", async () => {
    const browser = fakeBrowser({ "/": { main: main("x") } });
    await audit(browser);
    // Helm open overlays the app below 1024 px and takes a column above it.
    assert.deepEqual(browser.state.storage, [[HELM_OPEN_KEY, "false"]]);
    assert.equal(browser.state.shots.length, 2);
    for (const shot of browser.state.shots) {
      assert.equal(shot.fullPage, true);
      assert.equal(shot.style, SCREENSHOT_STYLE);
    }
    // The closed panel's launcher, and its dock's composer, a body child outside the shell (in
    // sweep16 every shot showed it over the app); the app scrolls in a clipped, layout-contained pane.
    assert.match(SCREENSHOT_STYLE, /\[data-helm-shell\] \{ visibility: hidden !important; \}/u);
    assert.match(
      SCREENSHOT_STYLE,
      /\[data-helm-dock\], \[data-helm-overlay\], \[data-helm-toasts\] \{ display: none !important; \}/u,
    );
    assert.match(
      SCREENSHOT_STYLE,
      /main, :has\(main\)\)[^{]*\{ overflow-x: clip !important; overflow-y: visible !important; contain: none !important; \}/u,
    );
  });

  test("an assertion's path is read even when no link reaches it", async () => {
    const browser = fakeBrowser({
      "/": { main: main("Home") },
      "/stories?section=brookwatch": { main: main("x", ["/stories/canal-wildlife"]) },
    });
    const round = await audit(browser, {
      assertions: [
        { path: "/stories?section=brookwatch", link: "/stories/canal-wildlife" },
        { path: "/missing", contains: "y" },
      ],
    });
    assert.deepEqual(
      round.assertions.map((assertion) => assertion.passed),
      [true, null],
    );
    assert.deepEqual(round.unreadablePaths, ["/missing"]);
  });

  test("Karst's not-found page on a crawled or asserted path fails the round, naming the path", async () => {
    const round = await audit(
      fakeBrowser({
        "/": { notFound: true, links: ["/tools"] },
        "/tools": { main: main("Tools") },
        "/print": { notFound: true },
      }),
      { assertions: [{ path: "/print", contains: "Rota" }] },
    );
    assert.equal(round.success, false);
    assert.deepEqual(
      round.issues.map((issue) => [issue.path, issue.reason]),
      [
        ["/", "not-found"],
        ["/print", "not-found"],
      ],
    );
    assert.deepEqual(round.checkedPaths, ["/", "/tools"]);
    assert.deepEqual(round.unreadablePaths, []);
    assert.equal(round.assertions[0].passed, false);
    assert.equal(round.pages["/"].notFound, true);
  });

  test("a page with no main is unreadable rather than failed", async () => {
    const round = await audit(fakeBrowser({ "/": { chrome: "<div>App</div>" } }));
    assert.deepEqual(round.unreadablePaths, ["/"]);
    assert.equal(round.success, true);
  });

  test("an empty main fails", () => {
    const round = summarizeRound({
      crawl: { issues: [], checkedPaths: ["/"], truncation: null },
      pages: new Map([["/", { status: 200, main: main(""), screenshots: [] }]]),
      consoleErrors: [],
      pageErrors: [],
      expected: ["x"],
      assertions: [],
    });
    assert.deepEqual(
      round.issues.map((issue) => issue.reason),
      ["empty-main"],
    );
  });

  // Run 20261126T173309015Z-abb363: builds showed "N of M spots left", the follow-up relabelled it
  // "Spots left: N"; a match ignoring case called the label present before the edit.
  test("the expected text is found with its case, so a build's lower-case phrase is not it", () => {
    const roundOf = (text) =>
      summarizeRound({
        crawl: { issues: [], checkedPaths: ["/"], truncation: null },
        pages: new Map([["/", { status: 200, main: main(text), screenshots: [] }]]),
        consoleErrors: [],
        pageErrors: [],
        expected: ["Spots left"],
        assertions: [],
      });
    const build = roundOf("Sunrise Flow 3 of 12 spots left");
    const followUp = roundOf("Sunrise Flow Spots left: 3");
    const label = (paths) => ({ "Spots left": paths });
    assert.deepEqual([build.expectFoundOn, build.expectCaselessOn], [label([]), label(["/"])]);
    assert.deepEqual(
      [followUp.expectFoundOn, followUp.expectCaselessOn],
      [label(["/"]), label([])],
    );
    assert.equal(landedState("Spots left", build, followUp), true);
    // Only in another case after the edit proves nothing either way; absent in any case fails.
    assert.equal(landedState("Spots left", build, build), null);
    assert.equal(
      landedState("Spots left", roundOf("Sunrise Flow"), roundOf("SPOTS LEFT: 3")),
      null,
    );
    assert.equal(
      landedState("Spots left", roundOf("Sunrise Flow"), roundOf("Sunrise Flow")),
      false,
    );
  });

  test("a component's render-failure fallback fails, with or without a main around it", async () => {
    const round = await audit(
      fakeBrowser({
        "/": {
          main: main("This section could not render."),
          componentErrors: ["src/app.tsx#Stories"],
          links: ["/about"],
        },
        "/about": { componentErrors: ["src/app.tsx#App"] },
      }),
    );
    assert.equal(round.success, false);
    assert.deepEqual(
      round.issues
        .filter((issue) => issue.reason === "component-fallback")
        .map((issue) => [issue.path, issue.reason, issue.detail]),
      [
        ["/", "component-fallback", "Shows the render-failure fallback for src/app.tsx#Stories."],
        ["/about", "component-fallback", "Shows the render-failure fallback for src/app.tsx#App."],
      ],
    );
  });

  test("an external redirect and a download are no pages and no failures", async () => {
    const round = await audit(
      fakeBrowser({
        "/": { main: main("x"), links: ["/out", "/export.csv", "/data.json"] },
        "/out": { url: "https://elsewhere.test/", main: main("not ours") },
        "/export.csv": { throws: "Download is starting" },
        "/data.json": { contentType: "application/json" },
      }),
    );
    assert.equal(round.success, true);
    assert.deepEqual(Object.keys(round.pages), ["/"]);
  });
});

describe("manifest and spend guard", () => {
  const manifest = (overrides = {}) => ({
    schema: MANIFEST_SCHEMA,
    frozenAt: "2026-11-04",
    question: "q",
    scoring: "s",
    provider: { harness: "pi", model: "anthropic/some-model", reasoning: "low" },
    budget: { maxToolCalls: 10, deadlineMs: 1_000 },
    arms: [
      { id: "off", ref: "abc" },
      { id: "on", ref: "def" },
    ],
    briefs: ["todo", "bakery"],
    repetitions: 2,
    orderSeed: 7,
    ...overrides,
  });
  const facts = (overrides = {}) => ({
    manifestTracked: true,
    manifestDirty: false,
    toolDirty: false,
    armCommits: { off: "a".repeat(40), on: "b".repeat(40) },
    ...overrides,
  });
  const parse = (value) => parseManifest(JSON.stringify(value), Object.keys(briefs));

  test("parsing refuses what cannot run at all", () => {
    assert.equal(parse(manifest()).arms.length, 2);
    assert.throws(() => parse(manifest({ schema: "x" })), /schema must be/u);
    assert.throws(() => parse(manifest({ briefs: ["nope"] })), /unknown brief "nope"/u);
    assert.throws(
      () => parse(manifest({ budget: { maxToolCalls: 0, deadlineMs: 1 } })),
      /maxToolCalls/u,
    );
    assert.throws(() => parse(manifest({ arms: [] })), /arms must not be empty/u);
    assert.throws(() => parse(manifest({ arms: [{ id: "a", ref: "--output=x" }] })), /no git ref/u);
    assert.throws(
      () =>
        parse(
          manifest({
            arms: [
              { id: "a", ref: "x" },
              { id: "a", ref: "y" },
            ],
          }),
        ),
      /arm ids repeat/u,
    );
    assert.throws(() => parse(manifest({ orderSeed: -1 })), /orderSeed must be/u);
  });

  test("an arm names its options and marker and nothing else", () => {
    const arms = (on) =>
      manifest({
        arms: [
          { id: "off", ref: "abc" },
          { id: "on", ...on },
        ],
      });
    const value = parse(
      arms({ ref: "abc", instructionSet: ["probing", "coder"], promptMarker: "### solid: x" }),
    );
    assert.deepEqual(value.arms[1].instructionSet, ["probing", "coder"]);
    assert.deepEqual(armInstructionSet(value.arms[1]), ["coder", "probing"]);
    assert.deepEqual(armInstructionSet(value.arms[0]), []);
    // `env` was accepted and ignored once; now it refuses, naming the key and the arm.
    assert.throws(
      () => parse(arms({ ref: "abc", env: { KARST_X: "1" } })),
      /arm on has unknown key "env"/u,
    );
    for (const instructionSet of [
      "prepared",
      ["Guidance"],
      ["guidance_inline"],
      ["-x"],
      [""],
      [3],
      ["coder", "coder"],
    ]) {
      assert.throws(
        () => parse(arms({ ref: "abc", instructionSet })),
        /instructionSet .* is not a list of distinct instruction option ids/u,
        String(instructionSet),
      );
    }
    assert.throws(() => parse(arms({ ref: "abc", promptMarker: " " })), /promptMarker must be/u);
  });

  test("without a seed every block runs the manifest's arm order", () => {
    const value = parse(manifest({ orderSeed: undefined }));
    assert.deepEqual(
      expandSchedule(value).map(
        (trial) => `${String(trial.block)}.${String(trial.position)} ${trial.id}`,
      ),
      [
        "1.1 off.todo.1",
        "1.2 on.todo.1",
        "2.1 off.bakery.1",
        "2.2 on.bakery.1",
        "3.1 off.todo.2",
        "3.2 on.todo.2",
        "4.1 off.bakery.2",
        "4.2 on.bakery.2",
      ],
    );
  });

  test("every committed manifest parses, except those whose arms carry env", async () => {
    const directory = join(HERE, "manifests");
    const names = (await readdir(directory)).filter((name) => name.endsWith(".json"));
    const refused = [];
    for (const name of names) {
      const text = await readFile(join(directory, name), "utf8");
      try {
        parseManifest(text, Object.keys(briefs));
      } catch (error) {
        assert.match(error.message, /has unknown key "env"$/u, name);
        refused.push(name);
      }
    }
    assert.deepEqual(refused.sort(), [
      "application-write-operations-t3-haiku-2026-11-08.json",
      "application-write-operations-t3-luna-2026-11-08.json",
    ]);
  });

  test("the schedule crosses arms, briefs and repetitions, and can be narrowed", () => {
    const value = parse(manifest());
    assert.equal(expandSchedule(value).length, 8);
    assert.deepEqual(
      expandSchedule(value, { arms: ["on"], briefs: ["bakery"] }).map((trial) => trial.id),
      ["on.bakery.1", "on.bakery.2"],
    );
    assert.throws(() => expandSchedule(value, { arms: ["other"] }), /no arm other/u);
    assert.throws(() => expandSchedule(value, { briefs: ["tracker"] }), /no brief tracker/u);
  });

  const sixBlocks = (orderSeed) =>
    parse(manifest({ briefs: ["todo", "tracker", "bakery"], repetitions: 2, orderSeed }));
  const orders = (schedule) => {
    const byBlock = new Map();
    for (const trial of schedule)
      byBlock.set(trial.block, [...(byBlock.get(trial.block) ?? []), trial]);
    return [...byBlock.values()].map((block) => block.map((trial) => trial.arm.id).join(","));
  };

  test("per brief the seed orders one repetition and the next reverses it", () => {
    const schedule = expandSchedule(sixBlocks(7));
    assert.deepEqual(expandSchedule(sixBlocks(7)), schedule);
    assert.equal(schedule.length, 12);
    const blockOrders = orders(schedule);
    assert.equal(blockOrders.length, 6);
    // Blocks 1-3 are repetition 1 of todo, tracker and bakery; blocks 4-6 repetition 2.
    for (let seed = 0; seed < 20; seed += 1) {
      const seeded = orders(expandSchedule(sixBlocks(seed)));
      for (let brief = 0; brief < 3; brief += 1) {
        assert.equal(seeded[brief + 3], seeded[brief].split(",").reverse().join(), String(seed));
      }
    }
    for (const trial of schedule) {
      assert.equal(
        trial.position,
        trial.arm.id === blockOrders[trial.block - 1].split(",")[0] ? 1 : 2,
      );
    }
    // The seed decides the order: ten seeds give more than one schedule.
    const seeds = Array.from({ length: 10 }, (_, seed) => orders(expandSchedule(sixBlocks(seed))));
    assert.ok(new Set(seeds.map((value) => value.join(";"))).size > 1);
  });

  test("narrowing keeps the seeded order, blocks and positions of what remains", () => {
    const value = sixBlocks(7);
    const full = expandSchedule(value);
    const kept = (trial) => ({ id: trial.id, block: trial.block, position: trial.position });
    assert.deepEqual(
      expandSchedule(value, { briefs: ["bakery", "todo"] }).map(kept),
      full.filter((trial) => trial.briefId !== "tracker").map(kept),
    );
    assert.deepEqual(
      expandSchedule(value, { arms: ["on"] }).map(kept),
      full.filter((trial) => trial.arm.id === "on").map(kept),
    );
  });

  test("the template parses and can never run", async () => {
    const template = parseManifest(
      await readFile(join(HERE, "manifests/template.json"), "utf8"),
      Object.keys(briefs),
    );
    const blockers = liveRunBlockers(template, facts({ armCommits: {} }));
    assert.ok(blockers.some((text) => text.startsWith("the model is not pinned")));
    assert.ok(blockers.some((text) => text === "frozenAt is a placeholder"));
    assert.ok(blockers.some((text) => text.startsWith("arm default:")));
    assert.ok(blockers.includes("arm variant: promptMarker is a placeholder"));
    assert.deepEqual(template.arms[1].instructionSet, ["prepared"]);
  });

  test("each frozen condition blocks a live run", () => {
    const value = parse(manifest());
    assert.deepEqual(liveRunBlockers(value, facts()), []);
    assert.deepEqual(liveRunBlockers(value, facts({ manifestTracked: false })), [
      "the manifest is not committed",
    ]);
    assert.deepEqual(liveRunBlockers(value, facts({ manifestDirty: true })), [
      "the manifest differs from its commit",
    ]);
    assert.deepEqual(liveRunBlockers(value, facts({ toolDirty: true })), [
      "tools/live-brief/ has uncommitted changes",
    ]);
    assert.deepEqual(liveRunBlockers(value, facts({ armCommits: { off: "a", on: null } })), [
      "arm on: def does not resolve to a commit",
    ]);
    assert.ok(
      liveRunBlockers(
        parse(manifest({ provider: { harness: "pi", model: "nomodel", reasoning: "low" } })),
        facts(),
      )
        .join()
        .includes("not pinned"),
    );
  });

  test("arms on different options need a marker on every arm with an option", () => {
    const on = (extra) => ({
      id: "on",
      ref: "def",
      instructionSet: ["probing", "prepared"],
      ...extra,
    });
    const blockers = (arms) => liveRunBlockers(parse(manifest({ arms })), facts());
    assert.deepEqual(blockers([{ id: "off", ref: "abc" }, on()]), [
      "arm on: runs prepared,probing beside other sets but declares no promptMarker",
    ]);
    assert.deepEqual(blockers([{ id: "off", ref: "abc" }, on({ promptMarker: "### x" })]), []);
    assert.deepEqual(
      liveRunBlockers(
        parse(
          manifest({
            orderSeed: undefined,
            arms: [{ id: "off", ref: "abc" }, on({ promptMarker: "### x" })],
          }),
        ),
        facts(),
      ),
      ["the arms run different instruction sets, but the manifest names no orderSeed"],
    );
    // One selection throughout, in any order, needs no marker: the arms differ in code, not prompt.
    assert.deepEqual(
      blockers([{ id: "off", ref: "abc", instructionSet: ["prepared", "probing"] }, on()]),
      [],
    );
    assert.deepEqual(
      blockers([
        { id: "off", ref: "abc", instructionSet: [] },
        { id: "on", ref: "def" },
      ]),
      [],
    );
  });

  test("only the flag with no blocker spends", () => {
    assert.equal(decideRun({ confirmSpend: false, blockers: [] }).kind, "dry-run");
    assert.equal(decideRun({ confirmSpend: false, blockers: ["x"] }).kind, "dry-run");
    assert.equal(decideRun({ confirmSpend: true, blockers: ["x"] }).kind, "refused");
    assert.equal(decideRun({ confirmSpend: true, blockers: [] }).kind, "live");
  });

  const cli = (args) =>
    new Promise((done) => {
      execFile(
        process.execPath,
        [join(HERE, "run.mjs"), ...args],
        { cwd: REPOSITORY, timeout: 60_000 },
        (error, stdout, stderr) => done({ code: error?.code ?? 0, stdout, stderr }),
      );
    });

  test("the command with no flag prints the plan and stops", async () => {
    const result = await cli(["--manifest", join(HERE, "manifests/template.json")]);
    assert.equal(result.code, 0, result.stderr);
    // Each trial's line names its block and position and the set its chat runs.
    assert.match(result.stdout, /^ {2}1\.[12] +default\.todo\.1 +default +REPLACE/mu);
    assert.match(result.stdout, /^ {2}1\.[12] +variant\.todo\.1 +prepared +REPLACE/mu);
    assert.match(result.stdout, /a live run would refuse/u);
    assert.ok(
      result.stdout.includes(
        `No model was called. To spend tokens on these trials, add ${SPEND_FLAG}.`,
      ),
    );
  });

  test("trials start from a release of each arm's commit unless --source asks for source", async () => {
    const template = ["--manifest", join(HERE, "manifests/template.json")];
    const [release, source] = await Promise.all([cli(template), cli([...template, "--source"])]);
    assert.equal(source.code, 0, source.stderr);
    const startLines = (result) => result.stdout.split("\n").filter((l) => l.startsWith("start "));
    assert.deepEqual(startLines(release), [
      "start      a release of each arm's commit, installed privately (--source starts from source)",
    ]);
    assert.deepEqual(startLines(source), [
      "start      from source: a clean checkout of each arm's commit (--source)",
    ]);
    // Only the start line differs.
    assert.deepEqual(
      source.stdout.split("\n").filter((l) => !l.startsWith("start ")),
      release.stdout.split("\n").filter((l) => !l.startsWith("start ")),
    );
  });

  test("--parallel adds one line to the plan, and refuses what splits a block", async () => {
    const template = ["--manifest", join(HERE, "manifests/template.json")];
    const [plain, parallel, split] = await Promise.all([
      cli(template),
      cli([...template, "--parallel", "2"]),
      cli([...template, "--parallel", "3"]),
    ]);
    assert.equal(parallel.code, 0, parallel.stderr);
    const lines = plain.stdout.split("\n");
    const at = lines.findIndex((line) => line.startsWith("order "));
    lines.splice(at + 1, 0, "parallel   2 trials at once; a block's trials start together");
    assert.equal(parallel.stdout, lines.join("\n"));
    assert.equal(split.code, 1);
    assert.equal(split.stdout, "");
    assert.match(split.stderr, /--parallel must be 1 or a multiple of the 2 arms per block/u);
  });

  test("the flag refuses an uncommitted manifest before loading anything live", async () => {
    // Never run this with a committed manifest: past the guard the command starts Pi. The manifest
    // here is a temporary file, which `git ls-files` cannot track.
    const directory = await mkdtemp(join(tmpdir(), "live-brief-manifest-"));
    try {
      const path = join(directory, "manifest.json");
      await writeFile(path, JSON.stringify(manifest()));
      const result = await cli(["--manifest", path, SPEND_FLAG]);
      assert.equal(result.code, 2, result.stderr);
      assert.match(result.stdout, /the manifest is not committed/u);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("a misspelt flag is an error, not a dry run that looks like a spend", async () => {
    const result = await cli([
      "--manifest",
      join(HERE, "manifests/template.json"),
      "--confirm-spend",
    ]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Unknown option/u);
  });
});

describe("the start of a trial's project", () => {
  const A = "a".repeat(40);
  const B = "b".repeat(40);
  /** Preparers that record each call and prepare nothing. */
  const preparers = () => {
    const calls = [];
    return {
      calls,
      source: async (commit) => {
        calls.push(`source ${commit[0]}`);
        return { checkout: `/checkouts/${commit}` };
      },
      release: async (commit) => {
        calls.push(`release ${commit[0]}`);
        return { bin: `/releases/${commit}/bin`, version: `0.0.0-dev.g${commit}` };
      },
    };
  };

  test("--source selects the source start; without it, the release start", () => {
    assert.equal(startOf(false), "release");
    assert.equal(startOf(true), "source");
  });

  test("a release start installs each distinct commit once", async () => {
    const { calls, source, release } = preparers();
    const starts = await prepareStarts({
      commits: [A, B, A, B],
      start: "release",
      source,
      release,
    });
    assert.deepEqual(calls, ["release a", "release b"]);
    assert.deepEqual(starts.get(A), {
      start: "release",
      bin: `/releases/${A}/bin`,
      version: `0.0.0-dev.g${A}`,
    });
  });

  test("a source start prepares each distinct commit's checkout and builds no release", async () => {
    const { calls, source, release } = preparers();
    const starts = await prepareStarts({ commits: [A, A], start: "source", source, release });
    assert.deepEqual(calls, ["source a"]);
    assert.deepEqual(starts.get(A), { start: "source", checkout: `/checkouts/${A}` });
  });

  test("a stop between commits prepares no further commit", async () => {
    const { calls, source } = preparers();
    const stop = new AbortController();
    const release = async (commit) => {
      calls.push(commit[0]);
      stop.abort(new Error("interrupted by SIGINT"));
      return { bin: "/bin", version: "v" };
    };
    await assert.rejects(
      prepareStarts({ commits: [A, B], start: "release", source, release, signal: stop.signal }),
      /interrupted by SIGINT/u,
    );
    assert.deepEqual(calls, ["a"]);
  });

  test("a release service runs the release's karst, first on PATH; a source one karst-source", () => {
    const release = serviceCommand({ start: "release", bin: "/r/bin", version: "v" }, 4100, {
      PATH: "/usr/bin",
      HOME: "/h",
    });
    assert.deepEqual(release, {
      command: "/r/bin/karst",
      args: ["start", "--port", "4100"],
      env: { PATH: "/r/bin:/usr/bin", HOME: "/h" },
    });
    const source = serviceCommand({ start: "source", checkout: "/c" }, 4100, { PATH: "/usr/bin" });
    assert.deepEqual(source, {
      command: process.execPath,
      args: ["/c/tools/karst-source.mjs", "start", "--port", "4100"],
      env: { PATH: "/usr/bin" },
    });
  });

  test("a command in its own group ends, fails with its stderr, or dies whole when stopped", async () => {
    const node = (script) => [process.execPath, ["--input-type=module", "-e", script]];
    await runInGroup(...node("process.exit(0)"));
    await assert.rejects(
      runInGroup(...node('process.stderr.write("no such example"); process.exit(2)')),
      /no such example/u,
    );
    // `karst create` runs its package manager as a child: a stop must reach that child too.
    const directory = await mkdtemp(join(tmpdir(), "live-brief-group-"));
    const pidFile = join(directory, "grandchild.pid");
    const stop = new AbortController();
    try {
      const running = runInGroup(
        ...node(`
          import { spawn } from "node:child_process";
          import { writeFileSync } from "node:fs";
          const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
          writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
          setInterval(() => {}, 1000);
        `),
        { signal: stop.signal },
      );
      const deadline = Date.now() + 10_000;
      let pid;
      while (pid === undefined && Date.now() < deadline) {
        pid = await readFile(pidFile, "utf8").then(Number, () => undefined);
        if (pid === undefined) await new Promise((done) => setTimeout(done, 20));
      }
      assert.ok(pid !== undefined, "the grandchild started");
      stop.abort(new Error("interrupted by SIGINT"));
      await assert.rejects(running, /interrupted by SIGINT/u);
      const alive = () => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      while (alive() && Date.now() < deadline) await new Promise((done) => setTimeout(done, 20));
      assert.equal(alive(), false, "the grandchild was killed with its group");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("accounts on", () => {
  const SESSION = "karst-0123456789ab.session_token";
  const INVITE = "karst-0123456789ab.invite";

  test("enables auth in the project's configuration and keeps its other keys", async () => {
    const project = await mkdtemp(join(tmpdir(), "live-brief-accounts-"));
    try {
      const config = { data: { database: { kind: "sqlite" } }, auth: { signup: "invite" } };
      await writeFile(join(project, "karst.config.json"), JSON.stringify(config));
      await enableAccounts(project);
      assert.deepEqual(JSON.parse(await readFile(join(project, "karst.config.json"), "utf8")), {
        ...config,
        auth: { signup: "invite", enabled: true },
      });
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  test("reads the last admin link karst start printed", () => {
    const log = [
      "service: running",
      "browser: http://127.0.0.1:4100/",
      "admin link: http://127.0.0.1:4100/__karst/sign-in?invite=old",
      "admin link: http://127.0.0.1:4100/__karst/sign-in?invite=new",
      "control: ...",
    ].join("\n");
    assert.equal(adminLinkIn(log), "http://127.0.0.1:4100/__karst/sign-in?invite=new");
    assert.equal(adminLinkIn("service: running\n"), undefined);
  });

  test("redeems the link and signs up as admin, as the sign-in page does", async () => {
    const requests = [];
    const fakeFetch = async (url, init = {}) => {
      requests.push({ url: String(url), ...init });
      if (String(url).includes("invite=")) {
        return new Response(null, {
          status: 303,
          headers: [["set-cookie", `${INVITE}=i1; Path=/__karst; HttpOnly; SameSite=Lax`]],
        });
      }
      return new Response(JSON.stringify({ user: { email: "admin@example.com" } }), {
        status: 200,
        headers: [
          ["set-cookie", `${SESSION}=s1; Path=/; HttpOnly; SameSite=Lax`],
          ["set-cookie", `${INVITE}=; Max-Age=0; Path=/__karst`],
        ],
      });
    };
    const cookies = await signUpAdmin({
      baseUrl: "http://127.0.0.1:4100/",
      link: "http://localhost:4100/__karst/sign-in?invite=tok",
      fetchImpl: fakeFetch,
    });
    // The spent invite cookie is cleared; only the session remains.
    assert.deepEqual(cookies, [{ name: SESSION, value: "s1" }]);
    assert.equal(requests[0].url, "http://127.0.0.1:4100/__karst/sign-in?invite=tok");
    assert.equal(requests[0].redirect, "manual");
    assert.equal(requests[1].url, "http://127.0.0.1:4100/__karst/auth/sign-up/email");
    assert.equal(requests[1].method, "POST");
    // A POST with no same-origin Origin has no identity.
    assert.equal(requests[1].headers.origin, "http://127.0.0.1:4100");
    assert.equal(requests[1].headers.cookie, `${INVITE}=i1`);
    const body = JSON.parse(requests[1].body);
    assert.equal(body.email, "admin@example.com");
    assert.ok(body.password.length >= 16);
  });

  test("a sign-up the service refuses fails the start with its answer", async () => {
    const tokenWithoutCookie = async (url) =>
      String(url).includes("invite=")
        ? new Response(null, { status: 303, headers: [["set-cookie", `${INVITE}=i1`]] })
        : new Response('{"token":"secret-token"}', { status: 200 });
    const fakeFetch = async (url) =>
      String(url).includes("invite=")
        ? new Response(null, { status: 303, headers: [["set-cookie", `${INVITE}=i1`]] })
        : new Response('{"code":"KST_SIGN_UP_REFUSED"}', { status: 403 });
    await assert.rejects(
      signUpAdmin({
        baseUrl: "http://127.0.0.1:4100/",
        link: "http://127.0.0.1:4100/__karst/sign-in?invite=tok",
        fetchImpl: fakeFetch,
      }),
      /answered 403: \{"code":"KST_SIGN_UP_REFUSED"\}/u,
    );
    await assert.rejects(
      signUpAdmin({
        baseUrl: "http://127.0.0.1:4100/",
        link: "http://127.0.0.1:4100/__karst/sign-in?invite=tok",
        fetchImpl: tokenWithoutCookie,
      }),
      (error) =>
        /no session cookie/u.test(error.message) && !error.message.includes("secret-token"),
    );
    await assert.rejects(
      signUpAdmin({
        baseUrl: "http://127.0.0.1:4100/",
        link: "http://127.0.0.1:4100/__karst/sign-in?invite=dead",
        fetchImpl: async () => new Response("KST_INVITE_LINK_INVALID", { status: 400 }),
      }),
      /the admin link answered 400 with no invite cookie/u,
    );
  });

  test("every request of the turn's driver carries the session", async () => {
    const seen = [];
    const fetchImpl = withCookies(
      async (url, init) => {
        seen.push(init.headers);
        return new Response("");
      },
      [
        { name: SESSION, value: "s1" },
        { name: "karst-0123456789ab.session_data", value: "d1" },
      ],
    );
    await fetchImpl("http://app.test/", { headers: { origin: "http://app.test" } });
    await fetchImpl("http://app.test/");
    const cookie = `${SESSION}=s1; karst-0123456789ab.session_data=d1`;
    assert.deepEqual(seen, [{ origin: "http://app.test", cookie }, { cookie }]);
  });
});

describe("host facts and the load gate", () => {
  const limits = { maxLoad: 10, minFreeBytes: 8 };
  const quiet = (at) => ({ at, load1: 2, availableBytes: 16 });

  test("the gate admits at once under the limits", async () => {
    const result = await loadGate([quiet(0), quiet(15)], limits, 600);
    assert.deepEqual(result, { admitted: true, reading: quiet(0) });
  });

  test("the gate waits through a busy reading", async () => {
    const busy = { at: 0, load1: 12, availableBytes: 16 };
    const short = { at: 15, load1: 2, availableBytes: 4 };
    const result = await loadGate([busy, short, quiet(30)], limits, 600);
    assert.deepEqual(result, { admitted: true, reading: quiet(30) });
    // A load equal to the limit is not below it.
    const atLimit = await loadGate(
      [{ at: 0, load1: 10, availableBytes: 16 }, quiet(15)],
      limits,
      600,
    );
    assert.equal(atLimit.reading.at, 15);
  });

  test("the gate gives up at the deadline", async () => {
    const busy = (at) => ({ at, load1: 30, availableBytes: 16 });
    const read = [];
    const readings = (function* () {
      for (let at = 0; ; at += 15) {
        read.push(at);
        yield busy(at);
      }
    })();
    const result = await loadGate(readings, limits, 60);
    assert.deepEqual(result, { admitted: false, reading: busy(60) });
    assert.deepEqual(read, [0, 15, 30, 45, 60]);
  });

  test("the set files' hash is stable, ignores listing order and changes with one byte", () => {
    const files = [
      { path: "prompt.md", bytes: Buffer.from("# Prompt\n") },
      { path: "guidance/solid.md", bytes: Buffer.from("solid\n") },
    ];
    const hash = variantHash(files);
    assert.match(hash, /^[0-9a-f]{64}$/u);
    assert.equal(variantHash([...files].reverse()), hash);
    assert.notEqual(
      variantHash([files[0], { path: "guidance/solid.md", bytes: Buffer.from("solid!\n") }]),
      hash,
    );
    // A byte moved between two files is another set.
    assert.notEqual(
      variantHash([
        { path: "prompt.md", bytes: Buffer.from("# Prompt\ns") },
        { path: "guidance/solid.md", bytes: Buffer.from("olid\n") },
      ]),
      hash,
    );
    assert.equal(variantHash([]), null);
  });

  test("the lockfile reader finds Pi's version among its packages", () => {
    const excerpt = [
      "importers:",
      "  packages/cli:",
      "    dependencies:",
      "      '@earendil-works/pi-coding-agent':",
      "        specifier: 1.6.0",
      "        version: 1.6.0(@aws-sdk/credential-provider-node@3.972.83)(zod@4.6.7)",
      "packages:",
      "  '@earendil-works/pi-codemode@1.5.9':",
      "    resolution: {integrity: sha512-x}",
      "  '@earendil-works/pi-coding-agent@1.6.0':",
      "    resolution: {integrity: sha512-y}",
      "",
    ].join("\n");
    assert.equal(piVersionOf(excerpt), "1.6.0");
    assert.equal(piVersionOf("packages:\n  zod@4.6.7:\n"), null);
  });
});

describe("parallel dispatch", () => {
  /** Three blocks of two arms, as `expandSchedule` lays them out. */
  const schedule = [1, 2, 3].flatMap((block) =>
    ["a", "b"].map((id, index) => ({
      id: `${id}.todo.${String(block)}`,
      arm: { id, ref: "main" },
      briefId: "todo",
      repetition: block,
      block,
      position: index + 1,
    })),
  );
  /** Every pending promise callback and the dispatch's next step have run. */
  const settle = () => new Promise((done) => setImmediate(done));
  /** A dispatch whose trials end when the test ends them, and which logs each step. */
  const controlled = ({ parallel, admit, signal, onRecord }) => {
    const events = [];
    const ends = new Map();
    let gates = 0;
    const dispatched = dispatchSchedule({
      schedule,
      parallel,
      signal,
      onRecord,
      admit:
        admit ??
        (async () => {
          gates += 1;
          events.push(`gate ${String(gates)}`);
          return { admitted: true, reading: { load1: gates } };
        }),
      run: (trial, reading) => {
        events.push(`start ${trial.id}`);
        return new Promise((done) =>
          ends.set(trial.id, () => done({ id: trial.id, status: "ok", reading })),
        );
      },
    });
    const end = async (...ids) => {
      for (const id of ids) ends.get(id)();
      await settle();
    };
    return { events, end, dispatched };
  };

  test("--parallel is 1 or a positive multiple of the arms per block", () => {
    for (const parallel of [1, 2, 4, 6]) {
      assert.equal(parallelProblem(schedule, parallel), undefined, String(parallel));
    }
    assert.equal(
      parallelProblem(schedule, 3),
      "--parallel must be 1 or a multiple of the 2 arms per block",
    );
    for (const parallel of [0, -2, 1.5, Number.NaN]) {
      assert.equal(
        parallelProblem(schedule, parallel),
        "--parallel must be a positive integer",
        String(parallel),
      );
    }
    // `--arm` narrowing to one arm leaves one trial per block.
    assert.equal(
      parallelProblem(
        schedule.filter((trial) => trial.arm.id === "a"),
        3,
      ),
      undefined,
    );
  });

  test("at 2 a block's trials pass one gate and start together, a block after the last", async () => {
    const { events, end, dispatched } = controlled({ parallel: 2 });
    await settle();
    assert.deepEqual(events, ["gate 1", "start a.todo.1", "start b.todo.1"]);
    // The block's second trial ends first: the next block waits for the whole block.
    await end("b.todo.1");
    assert.equal(events.length, 3);
    await end("a.todo.1");
    assert.deepEqual(events.slice(3), ["gate 2", "start a.todo.2", "start b.todo.2"]);
    await end("a.todo.2", "b.todo.2");
    await end("b.todo.3", "a.todo.3");
    const { records, gaveUp, threw } = await dispatched;
    assert.equal(gaveUp, false);
    assert.equal(threw, false);
    // Schedule order, whatever order they ended in; a block's trials share its gate's reading.
    assert.deepEqual(
      records.map(({ id, reading }) => `${id} ${String(reading.load1)}`),
      ["a.todo.1 1", "b.todo.1 1", "a.todo.2 2", "b.todo.2 2", "a.todo.3 3", "b.todo.3 3"],
    );
  });

  test("at 4 two blocks run at once, and a block starts once one ends", async () => {
    const { events, end, dispatched } = controlled({ parallel: 4 });
    await settle();
    assert.deepEqual(events, [
      "gate 1",
      "start a.todo.1",
      "start b.todo.1",
      "gate 2",
      "start a.todo.2",
      "start b.todo.2",
    ]);
    await end("a.todo.2", "b.todo.2");
    assert.deepEqual(events.slice(6), ["gate 3", "start a.todo.3", "start b.todo.3"]);
    await end("a.todo.1", "b.todo.1", "a.todo.3", "b.todo.3");
    assert.equal((await dispatched).records.length, 6);
  });

  test("at 1 each trial passes the gate alone, one after another", async () => {
    const { events, end, dispatched } = controlled({ parallel: 1 });
    for (const trial of schedule) {
      await settle();
      assert.equal(events.at(-1), `start ${trial.id}`);
      await end(trial.id);
    }
    await dispatched;
    assert.deepEqual(events.filter((line) => line.startsWith("gate")).length, schedule.length);
  });

  test("a gate that gives up starts nothing more and records the rest not-run", async () => {
    let gates = 0;
    const { end, dispatched } = controlled({
      parallel: 2,
      admit: async () => {
        gates += 1;
        return gates === 1
          ? { admitted: true, reading: { load1: 1 } }
          : { admitted: false, reason: "load gate: busy" };
      },
    });
    await settle();
    await end("a.todo.1", "b.todo.1");
    const { records, gaveUp } = await dispatched;
    assert.equal(gaveUp, true);
    assert.deepEqual(
      records.map(({ id, status }) => `${id} ${status}`),
      [
        "a.todo.1 ok",
        "b.todo.1 ok",
        "a.todo.2 not-run",
        "b.todo.2 not-run",
        "a.todo.3 not-run",
        "b.todo.3 not-run",
      ],
    );
    assert.deepEqual(records[2], {
      id: "a.todo.2",
      briefId: "todo",
      repetition: 2,
      block: 2,
      position: 1,
      arm: { id: "a", ref: "main" },
      status: "not-run",
      reason: "load gate: busy",
    });
  });

  test("an interrupted run records the rest not-run at once and waits for the trials it started", async () => {
    const stop = new AbortController();
    const seen = [];
    const { events, end, dispatched } = controlled({
      parallel: 2,
      signal: stop.signal,
      onRecord: (records) => seen.push(records.map(({ id, status }) => `${id} ${status}`)),
    });
    await settle();
    stop.abort(new Error("interrupted by SIGTERM"));
    await settle();
    // Before the running block ends: a kill now still leaves the unstarted trials recorded.
    const notRun = ["a.todo.2", "b.todo.2", "a.todo.3", "b.todo.3"].map((id) => `${id} not-run`);
    assert.deepEqual(seen, [notRun]);
    await end("a.todo.1", "b.todo.1");
    assert.equal(events.filter((line) => line.startsWith("start")).length, 2);
    const { records, gaveUp } = await dispatched;
    assert.equal(gaveUp, false);
    assert.deepEqual(
      records.map(({ id, status }) => `${id} ${status}`),
      ["a.todo.1 ok", "b.todo.1 ok", ...notRun],
    );
    assert.equal(records[2].reason, "stopped: interrupted by SIGTERM");
  });

  /** A writer over `report` whose writes take a tick, so two would overlap if not queued. */
  const writerOver = (report, { failAt, onError } = {}) => {
    const written = [];
    const failures = [];
    let writing = 0;
    let overlapped = false;
    const writer = createReportWriter({
      report,
      write: async (text) => {
        writing += 1;
        overlapped ||= writing > 1;
        await settle();
        writing -= 1;
        if (written.length + 1 === failAt) throw new Error("disk full");
        written.push(JSON.parse(text));
      },
      onError: (error) => {
        failures.push(error);
        onError?.(error);
      },
    });
    return { writer, written, failures, overlapped: () => overlapped };
  };

  test("the report gets each record in schedule order, one write at a time", async () => {
    const report = { trials: [], summary: {} };
    const { writer, written, failures, overlapped } = writerOver(report);
    const { end, dispatched } = controlled({ parallel: 2, onRecord: writer.record });
    await settle();
    // The block's second trial ends first, and the first while its write runs.
    await end("b.todo.1");
    await end("a.todo.1");
    await end("a.todo.2", "b.todo.2");
    await end("a.todo.3", "b.todo.3");
    await dispatched;
    await writer.save();
    assert.equal(overlapped(), false);
    assert.deepEqual(failures, []);
    const ids = (value) => value.trials.map(({ id }) => id);
    assert.deepEqual(
      ids(report),
      schedule.map(({ id }) => id),
    );
    assert.deepEqual(report.summary, {
      ok: 6,
      failed: 0,
      inconclusive: 0,
      invalid: 0,
      "not-run": 0,
    });
    // Each write holds the report as it was when the write started.
    assert.deepEqual(ids(written[0]), ["b.todo.1"]);
    assert.deepEqual(ids(written.at(-1)), ids(report));
  });

  test("a report that cannot be written stops the dispatch", async () => {
    const report = { trials: [], summary: {} };
    const stop = new AbortController();
    // As run.mjs wires it: the first failed write aborts the run's signal.
    const { writer, written, failures } = writerOver(report, {
      failAt: 1,
      onError: (error) => stop.abort(error),
    });
    const { events, end, dispatched } = controlled({
      parallel: 2,
      signal: stop.signal,
      onRecord: writer.record,
    });
    await settle();
    assert.equal(writer.error, undefined);
    await end("a.todo.1");
    await settle();
    assert.equal(stop.signal.reason?.message, "disk full");
    await end("b.todo.1");
    // The running block ends; the next one never starts.
    assert.equal(events.filter((line) => line.startsWith("start")).length, 2);
    const { records } = await dispatched;
    assert.deepEqual(
      records.map(({ id, status }) => `${id} ${status}`),
      [
        "a.todo.1 ok",
        "b.todo.1 ok",
        "a.todo.2 not-run",
        "b.todo.2 not-run",
        "a.todo.3 not-run",
        "b.todo.3 not-run",
      ],
    );
    // After the first failure the writer writes nothing more.
    await writer.save();
    assert.deepEqual(written, []);
    assert.equal(failures.length, 1);
    assert.equal(writer.error.message, "disk full");
  });

  test("the report records the parallelism it ran with", () => {
    const report = newReport({
      runId: "run",
      manifestPath: "tools/live-brief/manifests/template.json",
      manifestBytes: Buffer.from("{}"),
      manifest: {
        question: "q",
        scoring: "s",
        arms: [{ id: "a", ref: "main" }],
      },
      facts: { manifestCommit: null, head: null, toolTree: null, armCommits: { a: null } },
      armFacts: { a: { instructionSet: [], variantSha256: null, piVersion: null } },
      selection: { arms: [], briefs: [] },
      limits: { maxLoad: 10, minFreeBytes: 8 },
      parallel: 2,
      start: "release",
    });
    assert.equal(report.parallel, 2);
    assert.deepEqual(report.loadGate, { maxLoad: 10, minFreeBytes: 8 });
    assert.deepEqual(report.trials, []);
    // Each arm names its start; the release version is set once it is installed.
    assert.equal(report.arms.a.start, "release");
    assert.equal(report.arms.a.release, null);
  });

  // Run 20261127T133616796Z-b33f75: stopped while it rewrote report.json in place, the run left a
  // 0-byte report and every verdict was lost.
  test("a report write killed at any moment leaves the last complete report", async () => {
    const dir = await mkdtemp(join(tmpdir(), "live-brief-report-"));
    const path = join(dir, "report.json");
    // Each write is a few MB, so a kill lands inside one.
    const script = `
      import { writeFileAtomically } from ${JSON.stringify(join(HERE, "report.mjs"))};
      const path = ${JSON.stringify(path)};
      for (let index = 0; ; index += 1) {
        await writeFileAtomically(path, JSON.stringify({ index, trials: "x".repeat(4_000_000) }));
        if (index === 0) process.stdout.write("ready\\n");
      }
    `;
    try {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
          stdio: ["ignore", "pipe", "inherit"],
        });
        const exited = new Promise((done) => child.once("exit", done));
        await new Promise((done) => child.stdout.once("data", done));
        await new Promise((done) => setTimeout(done, 20 + attempt * 7));
        child.kill("SIGKILL");
        await exited;
        const report = JSON.parse(await readFile(path, "utf8"));
        assert.equal(report.trials.length, 4_000_000);
      }
      // A killed write may leave its temporary file; a finished one leaves none.
      const before = await readdir(dir);
      assert.ok(
        before.every((name) => name === "report.json" || name.endsWith(".tmp")),
        before,
      );
      await writeFileAtomically(path, "{}\n");
      assert.equal(await readFile(path, "utf8"), "{}\n");
      assert.deepEqual((await readdir(dir)).sort(), before.sort());
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

test("the wire names this harness speaks still exist in the product", async () => {
  // The fake server in conversation.test.mjs cannot notice a renamed route: this file can.
  const read = (path) => readFile(join(REPOSITORY, path), "utf8");
  const protocol = await read("packages/chat/src/protocol.ts");
  assert.ok(protocol.includes('collection: "/__karst/conversations"'));
  // The Helm create's options, and the row that names them when they are not the project's.
  assert.match(
    protocol,
    /readonly kind: "helm";\s+readonly route\?: HelmRouteV1;\s+readonly instructionSet\?: readonly string\[\];/u,
  );
  assert.match(
    protocol,
    /The row's instruction options, sorted; present only when they are not the project's\. \*\/\s+readonly instructionSet\?: readonly string\[\];/u,
  );
  // The arm check reads the set and the prompt digest from each `agent attached` line.
  const devOutput = await read("packages/cli/src/project/dev-output.ts");
  assert.match(
    devOutput,
    /formatted\("agent attached"[\s\S]{0,200}instructionSet: event\.instructionSet,\s+prompt: event\.promptDigest,/u,
  );
  // `readActivityLog` reads `<stamp> <mark> <message>`; a line without its mark reads as message
  // `attached`, and the arm check would find no attached line at all.
  assert.ok(devOutput.includes("append(`${logStamp(at)} ${SYMBOLS[line.tone]} ${escapeLine("));
  assert.match(devOutput, /const SYMBOLS[^}]*event: "✓"/u);
  assert.ok(protocol.includes('readonly type: "agent_settled"'));
  assert.ok(protocol.includes('readonly type: "question-opened"'));
  // Helm's continuation decision: a rename would leave every step waiting out its deadline.
  assert.ok(protocol.includes('readonly type: "continuation"; readonly outcome: "none"'));
  for (const outcome of ["starting", "not-started"])
    assert.ok(protocol.includes(`readonly outcome: "${outcome}";`), outcome);
  assert.ok(protocol.includes('["none", "starting", "not-started"] as const'));
  assert.ok(protocol.includes("readonly details: HelmContinuationDetailsV1;"));
  assert.ok(protocol.includes('readonly type: "agent_start"'));
  // The key that selects the conversation in the page open during a turn.
  const storage = await read("packages/helm/src/panel/storage.ts");
  assert.ok(storage.includes(`selectedSession: "${SELECTED_SESSION_KEY}"`));
  // The page's Helm link it waits for, and the client id its message is sent as.
  const panel = await read("packages/helm/src/panel/helm-panel.tsx");
  assert.match(
    panel,
    /data-helm-panel=""\s+data-state=[^\n]+\s+data-link=\{binding\.view\(\)\.link\}/u,
  );
  const shellClient = await read("packages/browser-shell/src/project-browser-client.ts");
  assert.ok(shellClient.includes(`PROJECT_BROWSER_CLIENT_ATTRIBUTE = "${CLIENT_ATTRIBUTE}"`));
  const binding = await read("packages/chat/src/binding.ts");
  assert.ok(binding.includes('HELM_CLIENT_HEADER = "x-karst-project-client"'));
  const authorRoutes = await read("packages/project-service/src/author-routes.ts");
  assert.ok(authorRoutes.includes('commands: "/__karst/history/commands"'));
  assert.ok(authorRoutes.includes("/__karst\\/program\\/questions\\/"));
  assert.ok(authorRoutes.includes("(submit|cancel|fail|skip)$"));
  const helm = await read("packages/browser-shell/src/project-browser-helm.ts");
  assert.ok(helm.includes('PROJECT_HELM_ELEMENT_ATTRIBUTE = "data-helm"'));
  // The audit's screenshots close Helm through its stored open state and hide its aside.
  const helmDocument = await read("packages/client-runtime/src/helm-document.ts");
  assert.ok(helmDocument.includes(`open: "${HELM_OPEN_KEY}"`));
  const shellAssets = await read("packages/browser-shell/src/project-shell-assets.ts");
  assert.ok(shellAssets.includes("`<aside data-helm-shell "));
  const preferences = await read("packages/project-service/src/agent-provider-preferences.ts");
  assert.ok(preferences.includes('["format", "harness", "model", "reasoning"]'));
});
