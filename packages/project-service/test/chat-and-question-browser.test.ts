/**
 * Pi questions and conversations in headless Chrome, on one project runtime (restarted once at the
 * end) and one browser. Every journey is scripted on the pinned Pi:
 *
 * 1. `await_program`: the development panel asks with each input template in its own placement
 *    (Form inline in chat, Wizard in the workspace, a Form with a five-option union in Helm's ask
 *    dialog, a Form in a named mount shown in both mounts of that name). The held Form survives a
 *    reload; a corrupted answer comes back as the host's issues inside the form; the dialog Form's
 *    portalled Select list takes clicks beside the dialog (BUGS #1072); a Cancel reaches Pi.
 * 2. `ask_questions`: the panel's tool card shows the choices form, which survives a reload,
 *    answers by keyboard, page by page, and skips with "Use your defaults"; each resumes the same
 *    turn and the answered row keeps the summary.
 * 3. `await_program` with `template`: one call shows a Form in the tool card, with a textarea,
 *    the plan's radios and Cancel; the answer resumes the same turn and the form ends.
 * 4. Typing on Pi: a steer waits behind a held named-mount question, which keeps waiting, and
 *    reaches the model only after the answer; a Stop removes an open choices question.
 * 5. Generate run questions: `handle.generate` with `onAsk`; the run first asks choices, which
 *    the page host shows in a modal without calling `onAsk`; the application then mounts the
 *    run's form question with `<Program question={ask} />`, the page host shows no copy, and
 *    the answer saves the program into the named mount.
 * 6. Application conversations: a chat opened with `conversations.open` asks a
 *    Wizard in a dialog of the page and fills the `summary` development target, which its named
 *    mount renders.
 * 7. Application conversations: the first send in an empty named mount's transcript generates
 *    its program; the page saves it with `handle.save()`.
 * 8. After a service restart both chats reopen by name with their transcripts and ask the model
 *    nothing; the saved dashboard renders again and the ephemeral summary has ended.
 * 9. The application chat's typed message answers its open choices question: the tool line shows
 *    the words, and the model receives them once, as the call's result.
 *
 * Lower layers own the rest: placements, claims, reload and Stop of run questions (assistant
 * `conversations`, `questions`; client-executor `program-conversation`), KST_QUESTION_REQUEST_INVALID refusals,
 * run cancellation and chat turns (`program-generation`, `program-questions`,
 * `helm-application-conversations`, `-runtime`), template submit, cancel and issue rendering
 * (catalog `input-forms`), program source importing the conversation API
 * (client-executor `program-package-binding`) and attachments (`attached-program-*`). Which
 * messages answer an open question by typing, with page context and picked elements, is
 * `helm-application-conversations`'.
 *
 * Browser and host code come from the generated runtime fixture; test global setup rebuilds it
 * when its sources changed.
 */
import { afterAll, describe, expect, test } from "vitest";
import type { Page } from "playwright";
import { encodeOperationResult } from "@karst/server-operation";
import { cleanupLifecycle, stop, waitForServed } from "./helpers/program-lifecycle.js";
import {
  assertProvider,
  boundProgram,
  chromium,
  cleanupSurfaces,
  embeddedPanel,
  failFastOn,
  openTab,
  PANEL,
  poll,
  sendIn,
  sendPrompt,
  startConversationProvider,
  startSurfacesRuntime,
  surfacesFixture,
  transcriptOf,
  untilChatReply,
  untilComposer,
  untilReply,
  type ConversationProvider,
  type PromptScript,
  type PwBrowser,
  type ScriptStep,
  type SurfacesFixture,
  type Tab,
} from "./helpers/program-surfaces.js";

type Json = Record<string, any>;

const EPHEMERAL_CREATE = {
  kind: "program",
  intent: "create",
  head: null,
  persistence: "ephemeral",
} as const;
const literal = (value: unknown) => ({ kind: "literal", value });
const RESULT = "{ amount: number }";

const REFUNDS_PROMPT = "Build the refund form the application places.";
const REFUNDS_REPLY = "The placed refund form is ready.";
const SUPPORT_PROMPT = "Set up my order summary.";
const SUPPORT_REPLY = "Your summary is ready.";
const DASHBOARD_PROMPT = "Show my order dashboard.";
const DASHBOARD_REPLY = "Your dashboard is ready.";

// The app chat opens in client-only code; handles live in signals.
// This UI fixture exposes native handles through a browser-global test probe.
const APP = `"use esm";
import "./App.css";
import { createSignal, onSettled, Show } from "solid-js";
import { Program, type ProgramHandle, type RunQuestion } from "karst/programs";
import { conversations, CompactChat, type Conversation } from "karst/chat";
// Template fills need karst/catalog in the installed bundle (KST_PROGRAM_IMPORT_NOT_BINDABLE otherwise).
import { Badge } from "karst/catalog";
// The journeys read handles, onAsk calls, the issued question and the generate answer from the page.
const probe = { asks: 0, started: null as unknown, refunds: (): ProgramHandle | undefined => undefined,
  question: (): RunQuestion | undefined => undefined, dashboard: (): ProgramHandle | undefined => undefined };
(globalThis as unknown as { __journeys?: typeof probe }).__journeys = probe;
export default function App() {
  const [chat, setChat] = createSignal<Conversation>();
  onSettled(() => { void conversations.open({ name: "support", instructions: "You help with orders." }).then(setChat); });
  const [refunds, setRefunds] = createSignal<ProgramHandle>();
  const [question, setQuestion] = createSignal<RunQuestion>();
  const [dash, setDash] = createSignal<ProgramHandle>();
  probe.refunds = refunds;
  probe.question = question;
  probe.dashboard = dash;
  const generate = () => {
    void refunds()?.generate(${JSON.stringify(REFUNDS_PROMPT)}, { onAsk: (ask: RunQuestion) => { probe.asks += 1; setQuestion(ask); } })
      .then((result) => { probe.started = result; });
  };
  return <main><h1 id="app-title">Orders</h1><Badge>orders</Badge>
    <section id="named-answer"><Program name="answer" fallback={<p>Answer fallback</p>} /></section>
    <section id="named-copy"><Program name="answer" fallback={<p>Copy fallback</p>} /></section>
    <button id="refunds-generate" onClick={generate}>Generate</button>
    <div id="refunds-mount"><Program name="refunds" ref={setRefunds} fallback={<p id="refunds-fallback">No form yet</p>} /></div>
    <div id="refunds-form"><Show when={question()}>{(ask) => <Program question={ask()} />}</Show></div>
    <section id="summary"><Program name="summary" fallback={<p id="summary-fallback">No summary yet</p>} /></section>
    <section id="chat"><Show when={chat()}>{(c) => <CompactChat conversation={c()} />}</Show></section>
    <section id="dashboard"><Program name="dashboard" ref={setDash} fallback={<p id="dashboard-fallback">No dashboard yet</p>} /></section>
    <section id="dashboard-chat"><CompactChat conversation={dash()?.conversation} /></section>
  </main>;
}
`;

// ---- scripts ----

/** Creates an unnamed ephemeral form with a catalog template and its answer entry; `formId()` names it. */
function templateForm(template: string, fills: Json, state: { formId: string }): ScriptStep[] {
  return [
    {
      kind: "call",
      name: "source_edit",
      arguments: {
        target: { kind: "program" },
        basis: EPHEMERAL_CREATE,
        files: [
          {
            kind: "write",
            path: "karst-programs/question/Preparing.tsx",
            source: "export function Preparing() { return <p>Preparing question</p>; }",
          },
        ],
      },
      expectResult: (result) => {
        expect(result, JSON.stringify(result)).toMatchObject({
          status: "saved",
          persistence: "ephemeral",
          target: { programId: expect.any(String) },
        });
        state.formId = (result.target as { programId: string }).programId;
      },
    },
    {
      kind: "call",
      name: "application_write",
      get arguments() {
        return {
          target: { kind: "program", programId: state.formId },
          operations: [
            {
              kind: "instance.create",
              template: { library: template },
              fills,
              placement: { kind: "new-module", path: `karst-programs/${state.formId}/Main.tsx` },
            },
          ],
        };
      },
      expectResult: (result) =>
        expect(result, JSON.stringify(result)).toMatchObject({
          status: "saved",
          entries: [{ index: 0, outcome: "changed", covered: true }],
        }),
    },
    {
      kind: "call",
      name: "source_edit",
      get arguments() {
        return {
          target: { kind: "program", programId: state.formId },
          files: [
            {
              kind: "write",
              path: `karst-programs/${state.formId}/Entry.tsx`,
              source: `import { ${template} } from "./Main";\nexport default function AnswerEntry(props: any) { return <${template} {...props} />; }`,
            },
          ],
        };
      },
      expectResult: (result) =>
        expect(result, JSON.stringify(result)).toMatchObject({ status: "saved" }),
    },
  ];
}

const WIZARD_FILLS = {
  result: literal(RESULT),
  labels: literal([{ path: "amount", label: "Amount" }]),
  steps: literal([{ label: "Threshold", fields: ["amount"] }]),
};

type Template = "Form" | "Wizard";
type Placement = "chat" | "dialog" | "workspace" | { readonly name: string };
/** More than four options: `Form` renders a Select, whose listbox portals outside the dialog. */
const PLANS = ["basic", "pro", "team", "business", "enterprise"];
const PLAN_RESULT = `{ plan: ${PLANS.map((plan) => JSON.stringify(plan)).join(" | ")} }`;

/** One `await_program` journey: the template, its placement and the answer it takes. */
interface Scenario {
  /** Distinguishes the prompt and the reply. */
  readonly name: string;
  readonly template: Template;
  readonly placement: Placement;
  readonly result: string;
  readonly labels: readonly { path: string; label: string }[];
  readonly value: Json;
  /** The field the scenario fills. */
  readonly field: "Amount" | "Plan";
}

const AMOUNT_LABELS = [{ path: "amount", label: "Amount" }];

const SCENARIOS: readonly Scenario[] = [
  {
    name: "Form",
    template: "Form",
    placement: "chat",
    result: 'import("src/answer").AmountAnswer',
    labels: AMOUNT_LABELS,
    value: { amount: 42 },
    field: "Amount",
  },
  {
    name: "Wizard",
    template: "Wizard",
    placement: "workspace",
    result: RESULT,
    labels: AMOUNT_LABELS,
    value: { amount: 42 },
    field: "Amount",
  },
  {
    name: "Plan form",
    template: "Form",
    placement: "dialog",
    result: PLAN_RESULT,
    labels: [{ path: "plan", label: "Plan" }],
    value: { plan: "pro" },
    field: "Plan",
  },
  {
    name: "Named form",
    template: "Form",
    placement: { name: "answer" },
    result: RESULT,
    labels: AMOUNT_LABELS,
    value: { amount: 42 },
    field: "Amount",
  },
];

const CANCEL_SCENARIO: Scenario = { ...SCENARIOS[0]!, name: "Form cancel" };

/** A development-panel turn that asks `scenario` and replies with the outcome. */
function askScript(scenario: Scenario, outcome: "answered" | "user"): PromptScript {
  const state = { formId: "" };
  const { name, template, placement, result: resultType } = scenario;
  const fills = {
    result: literal(resultType),
    labels: literal(scenario.labels),
    ...(template === "Wizard" ? { steps: literal([{ label: "Answer", fields: ["amount"] }]) } : {}),
  };
  return {
    prompt: `Ask with ${name}.`,
    steps: [
      ...templateForm(template, fills, state),
      {
        kind: "call",
        name: "await_program",
        get arguments() {
          return { programId: state.formId, result: resultType, placement };
        },
        expectResult: (result) =>
          expect(result, JSON.stringify(result)).toEqual(
            outcome === "answered"
              ? { status: "answered", value: scenario.value }
              : { status: "cancelled", reason: outcome },
          ),
      },
      { kind: "text", chunks: [`${name}: ${outcome}.`] },
    ],
  };
}

const CHOICES_PROMPT = "Ask me some choices.";
const CHOICES_REPLY = "Choices answered.";
const SKIP_PROMPT = "Ask me choices I will leave to you.";
const SKIP_REPLY = "Defaults taken.";
/** A single choice with descriptions and a recommended option, a multiple choice, and free text. */
const CHOICES: readonly Json[] = [
  {
    question: "Which direction?",
    why: "It sets the palette.",
    options: [
      { label: "Warm", description: "Earthy tones", recommended: true },
      { label: "Minimal", description: "Few colors, lots of space" },
    ],
  },
  {
    question: "Which pages?",
    options: [{ label: "Home" }, { label: "About", description: "Team and story" }],
    allow_multiple: true,
    allow_custom: false,
  },
  { question: "Anything else?" },
];
const CADENCE = {
  question: "How often are refunds reviewed?",
  options: [{ label: "Daily" }, { label: "Weekly", recommended: true }],
  allow_custom: false,
};

/** A development-panel turn that asks `questions` and replies once the call returns `expected`. */
function choicesScript(
  prompt: string,
  reply: string,
  questions: readonly Json[],
  expected: Json,
): PromptScript {
  return {
    prompt,
    steps: [
      {
        kind: "call",
        name: "ask_questions",
        arguments: { questions },
        expectResult: (result) => expect(result, JSON.stringify(result)).toEqual(expected),
      },
      { kind: "text", chunks: [reply] },
    ],
  };
}

/** One call creates the Form: a multiline name and a two-option plan. */
const ONE_CALL_PROMPT = "Ask with a one-call Form.";
const ONE_CALL_REPLY = "One-call Form: answered.";
const ONE_CALL_SCRIPT: PromptScript = {
  prompt: ONE_CALL_PROMPT,
  steps: [
    {
      kind: "call",
      name: "await_program",
      arguments: {
        template: "Form",
        result: '{ name: string; plan: "basic" | "pro" }',
        fills: { multiline: literal(["name"]) },
      },
      expectResult: (result) =>
        expect(result, JSON.stringify(result)).toEqual({
          status: "answered",
          value: { name: "Ada Lovelace", plan: "pro" },
        }),
    },
    { kind: "text", chunks: [ONE_CALL_REPLY] },
  ],
};

/**
 * Pi takes the steer with the named form's tool result, so the turn's next request is the
 * steer's. A named mount, unlike a modal dialog, leaves the panel's composer usable.
 */
const NAMED_WAIT_PROMPT = "Ask in a named mount while I steer.";
const STEER_TEXT = "Steer behind the held named form.";
const STEER_REPLY = "Steer heard after the named form.";
const STOP_PROMPT = "Ask me choices, then I stop.";
const unreachable = (what: string) => () => {
  throw new Error(`${what} returned a result to the model`);
};
const TYPING_SCRIPTS: readonly PromptScript[] = [
  {
    prompt: NAMED_WAIT_PROMPT,
    steps: [
      {
        kind: "call",
        name: "await_program",
        arguments: {
          template: "Form",
          result: RESULT,
          fills: { labels: literal(AMOUNT_LABELS) },
          placement: { name: "answer" },
        },
        expectResult: unreachable("the named form without the steer"),
      },
      { kind: "text", chunks: ["The named form's turn went on without the steer."] },
    ],
  },
  { prompt: STEER_TEXT, steps: [{ kind: "text", chunks: [STEER_REPLY] }] },
  {
    prompt: STOP_PROMPT,
    steps: [
      {
        kind: "call",
        name: "ask_questions",
        arguments: { questions: [CADENCE] },
        expectResult: unreachable("a stopped question"),
      },
      { kind: "text", chunks: ["The stopped turn went on."] },
    ],
  },
];

/** The application chat asks choices that take no custom text; the person types instead. */
const TYPED_PROMPT = "Ask me how often; I will type it.";
const TYPED_TEXT = "Every other Monday";
const TYPED_REPLY = "Every other Monday it is.";
const TYPED_SCRIPT = choicesScript(TYPED_PROMPT, TYPED_REPLY, [CADENCE], {
  status: "replied",
  text: TYPED_TEXT,
});

const ids = { refunds: "", summary: "", dashboard: "" };

/**
 * The run reads its bound program, asks choices (the page host shows them), asks a Wizard
 * (claimed by onAsk), then saves its program with the answer.
 */
function refundsScript(): PromptScript {
  const state = { formId: "" };
  return {
    prompt: REFUNDS_PROMPT,
    steps: [
      boundProgram("refunds", (programId) => {
        ids.refunds = programId;
      }),
      {
        kind: "call",
        name: "ask_questions",
        arguments: { questions: [CADENCE] },
        expectResult: (result) =>
          expect(result, JSON.stringify(result)).toEqual({
            status: "answered",
            answers: [{ question: CADENCE.question, selected: ["Weekly"], custom: "" }],
          }),
      },
      ...templateForm("Wizard", WIZARD_FILLS, state),
      {
        kind: "call",
        name: "await_program",
        get arguments() {
          return { programId: state.formId, result: RESULT, placement: "dialog" };
        },
        expectResult: (result) =>
          expect(result, JSON.stringify(result)).toEqual({
            status: "answered",
            value: { amount: 42 },
          }),
      },
      // No target: the run's own program.
      {
        kind: "call",
        name: "source_edit",
        get arguments() {
          return {
            files: [
              {
                kind: "write",
                path: `karst-programs/${ids.refunds}/Main.tsx`,
                source:
                  'export default function Shown() { return <p id="refunds-shown">Refunds over 42</p>; }\n',
              },
            ],
          };
        },
        expectResult: (result) =>
          expect(result, JSON.stringify(result)).toMatchObject({
            status: "saved",
            target: { kind: "program", programId: ids.refunds },
          }),
      },
      { kind: "text", chunks: [REFUNDS_REPLY] },
    ],
  };
}

const SUPPORT_TOOLS = [
  "read_programs",
  "source_edit",
  "application_write",
  "source_edit",
  "await_program",
  "source_edit",
];
/** The app chat reads the development targets, asks a Wizard in a dialog, then fills `summary`. */
function supportScript(): PromptScript {
  const state = { formId: "" };
  return {
    prompt: SUPPORT_PROMPT,
    steps: [
      {
        kind: "call",
        name: "read_programs",
        arguments: { query: { kind: "list" } },
        expectResult: (result) => {
          // The app chat sees the application's literal mount names.
          expect(result, JSON.stringify(result)).toMatchObject({
            outcome: "served",
            value: {
              mounts: expect.arrayContaining([
                expect.objectContaining({
                  name: "summary",
                  modulePath: "src/app.tsx",
                  programId: null,
                }),
              ]),
            },
          });
        },
      },
      ...templateForm("Wizard", WIZARD_FILLS, state),
      {
        kind: "call",
        name: "await_program",
        get arguments() {
          return { programId: state.formId, result: RESULT, placement: "dialog" };
        },
        expectResult: (result) =>
          expect(result, JSON.stringify(result)).toEqual({
            status: "answered",
            value: { amount: 42 },
          }),
      },
      {
        kind: "call",
        name: "source_edit",
        arguments: {
          target: { kind: "program", name: "summary" },
          basis: EPHEMERAL_CREATE,
          files: [
            {
              kind: "write",
              path: "karst-programs/summary/Main.tsx",
              source:
                'export default function Summary() { return <p id="summary-amount">Orders over 42</p>; }\n',
            },
          ],
        },
        expectResult: (result) => {
          expect(result, JSON.stringify(result)).toMatchObject({
            status: "saved",
            persistence: "ephemeral",
            target: { programId: expect.any(String) },
          });
          ids.summary = (result.target as { programId: string }).programId;
        },
      },
      { kind: "text", chunks: [SUPPORT_REPLY] },
    ],
  };
}

/** The generation run of the empty named mount, in the program's own conversation: the target defaults to its program. */
function dashboardScript(): PromptScript {
  return {
    prompt: DASHBOARD_PROMPT,
    steps: [
      boundProgram("dashboard", (programId) => {
        ids.dashboard = programId;
      }),
      {
        kind: "call",
        name: "source_edit",
        get arguments() {
          return {
            files: [
              {
                kind: "write",
                path: `karst-programs/${ids.dashboard}/Main.tsx`,
                source:
                  'export default function Dashboard() { return <p id="dashboard-amount">Orders over 10</p>; }\n',
              },
            ],
          };
        },
        expectResult: (result) =>
          expect(result, JSON.stringify(result)).toMatchObject({
            status: "saved",
            persistence: "ephemeral",
            target: { kind: "program", programId: ids.dashboard },
          }),
      },
      { kind: "text", chunks: [DASHBOARD_REPLY] },
    ],
  };
}

// ---- the stack ----

let browser: PwBrowser | undefined;
let provider: ConversationProvider | undefined;
let fixture: SurfacesFixture | undefined;
let closeRuntime: (() => Promise<void>) | undefined;
let url = "";

let started: Promise<void> | undefined;
/** The file's runtime and browser, started by the first case (`waitForServed` polls inside a test). */
function ready(): Promise<void> {
  return (started ??= (async () => {
    provider = await startConversationProvider([
      ...SCENARIOS.map((scenario) => askScript(scenario, "answered")),
      askScript(CANCEL_SCENARIO, "user"),
      choicesScript(CHOICES_PROMPT, CHOICES_REPLY, CHOICES, {
        status: "answered",
        answers: [
          { question: "Which direction?", selected: ["Minimal"], custom: "" },
          { question: "Which pages?", selected: ["Home", "About"], custom: "" },
          { question: "Anything else?", selected: [], custom: "Dark mode" },
        ],
      }),
      choicesScript(SKIP_PROMPT, SKIP_REPLY, CHOICES, { status: "skipped" }),
      ONE_CALL_SCRIPT,
      ...TYPING_SCRIPTS,
      TYPED_SCRIPT,
      refundsScript(),
      supportScript(),
      dashboardScript(),
    ]);
    failFastOn(() => provider?.failure);
    fixture = await surfacesFixture(
      {
        "src/app.tsx": APP,
        "src/answer.ts": "export interface AmountAnswer { amount: number }",
        "src/App.css": '@import "tailwindcss";\n@import "karst/catalog/theme.css";\n',
      },
      { agent: { protocols: ["source-edit"] } },
      { builtCatalog: true },
    );
    const runtime = await startSurfacesRuntime(fixture, provider);
    closeRuntime = runtime.close;
    await waitForServed(runtime.lane, 0);
    url = runtime.lane.runtime.browserUrl;
    browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  })());
}

afterAll(async () => {
  await browser?.close();
  await cleanupLifecycle();
  await closeRuntime?.();
  await provider?.close();
  await cleanupSurfaces();
  failFastOn(undefined);
}, 120_000);

/** A fresh tab on the application, its title rendered. */
async function application(): Promise<Tab & { readonly pw: Page }> {
  await ready();
  const tab = await openTab(browser!, url);
  await tab.untilText("#app-title", "Orders", 120_000);
  return Object.assign(tab, { pw: tab.page as unknown as Page });
}

/** The handle `status()` of the page probe's `handle`, read in the page. */
function statusOf(tab: Tab, handle: "refunds" | "dashboard"): Promise<Json | null> {
  return tab.page.evaluate(async (name) => {
    const probe = (
      globalThis as unknown as {
        __journeys?: Record<string, () => { status(): Promise<unknown> } | undefined>;
      }
    ).__journeys;
    const found = probe?.[name]?.();
    return found === undefined ? null : ((await found.status()) as Record<string, unknown>);
  }, handle);
}

const SUPPORT = "#chat [data-conversation-transcript]";
const DASHBOARD = "#dashboard-chat [data-conversation-transcript]";
/** The page host's and an application chat's question modal. */
const DIALOG = "[data-question-dialog]";
/** Under Studio's shell Helm's ask dialog holds a `dialog` question's form (`asksInDialog`). */
const ASK_DIALOG = "[data-question-ask-dialog]";

/** The support chat's finished turn: the message, the reply, one completed line per tool call, no open dialog. */
async function expectSupportTranscript(tab: Tab, id: string): Promise<void> {
  await untilChatReply(tab, SUPPORT, SUPPORT_REPLY, 120_000);
  expect(await transcriptOf(tab, SUPPORT)).toEqual({
    id,
    user: [expect.stringContaining(SUPPORT_PROMPT)],
    helm: [SUPPORT_REPLY],
    tools: SUPPORT_TOOLS.map((name) => `${name}:completed`),
    stop: false,
  });
  expect(await tab.count(DIALOG)).toBe(0);
}

/** The dashboard chat's finished generation: the first send, its reply and the run's two tool calls. */
async function expectDashboardTranscript(tab: Tab, id: string): Promise<void> {
  await untilChatReply(tab, DASHBOARD, DASHBOARD_REPLY, 120_000);
  expect(await transcriptOf(tab, DASHBOARD)).toEqual({
    id,
    user: [expect.stringContaining(DASHBOARD_PROMPT)],
    helm: [DASHBOARD_REPLY],
    tools: ["read_programs:completed", "source_edit:completed"],
    stop: false,
  });
}

async function question(tab: Tab, placement: Placement): Promise<string> {
  const selector =
    typeof placement === "object"
      ? "#named-answer"
      : placement === "dialog"
        ? ASK_DIALOG
        : placement === "workspace"
          ? "[data-question-workspace] [data-question]"
          : `${PANEL} [data-question-card] [data-question]`;
  await tab.until(
    "question form never mounted",
    (at) => document.querySelector(`${at} form`) !== null,
    selector,
    120_000,
  );
  return selector;
}

async function completeInput(page: Page, selector: string, scenario: Scenario): Promise<void> {
  const scope = page.locator(selector);
  if (scenario.field === "Amount") {
    await scope.getByLabel("Amount", { exact: true }).fill("42");
    return;
  }
  // BUGS #1072: the listbox is portalled to the body, outside the dialog, and still takes clicks.
  const trigger = scope.locator('button[aria-label="Plan"]');
  await trigger.click();
  const option = page.getByRole("option", { name: "pro", exact: true });
  expect(await option.evaluate((element, at) => element.closest(at) === null, selector)).toBe(true);
  await option.click();
  await expect.poll(() => trigger.textContent()).toContain("pro");
}

/** Corrupts the next transported answer of the Form at `selector`: the host's issues show in the form. */
async function refusedOnce(
  page: Page,
  selector: string,
  submit: () => Promise<void>,
): Promise<void> {
  const encoded = encodeOperationResult({ amount: "wrong" });
  if (!encoded.ok) throw new Error("invalid codec fixture");
  let issueReply: unknown;
  await page.route(
    "**/__karst/program/questions/*/submit",
    async (route) => {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      const response = await route.fetch({
        postData: JSON.stringify({ ...body, encodedValue: encoded.encoded }),
      });
      issueReply = await response.json();
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await submit();
  await expect.poll(() => issueReply).toMatchObject({ ok: false, issues: [{ path: ["amount"] }] });
  await expect
    .poll(() => page.locator(`${selector} [role="alert"]`).allTextContents())
    .toEqual([expect.stringContaining("Expected")]);
  const errorId = await page
    .locator(selector)
    .getByLabel("Amount", { exact: true })
    .getAttribute("aria-errormessage");
  expect(errorId).toBeTruthy();
  expect(await page.locator(`[id=${JSON.stringify(errorId)}]`).textContent()).toContain(
    "Expected number",
  );
  await page.unroute("**/__karst/program/questions/*/submit");
}

/**
 * The panel on New chat selects the support chat once its transcript shows; a panel question
 * belongs to a Helm chat of the panel's own, so New chat is chosen after that.
 */
async function panelOnNewChat(tab: Tab & { readonly pw: Page }): Promise<void> {
  const page = tab.pw;
  await embeddedPanel(tab);
  await tab.until(
    "the panel never selected the support chat",
    ([chat, sessions]) => {
      const id = document.querySelector(chat)?.getAttribute("data-conversation-transcript");
      return (
        id !== undefined &&
        id !== null &&
        id !== "" &&
        document.querySelector(sessions)?.getAttribute("data-helm-active-conversation") === id
      );
    },
    [SUPPORT, `${PANEL} [data-helm-action="sessions"]`] as const,
    120_000,
  );
  // New is on the chat picker's search row.
  await page.locator(`${PANEL} [data-helm-action="sessions"]`).click();
  await page.locator('[data-helm-action="new-session"]').click();
  await expect
    .poll(() =>
      page
        .locator(`${PANEL} [data-helm-action="sessions"]`)
        .getAttribute("data-helm-active-conversation"),
    )
    .toBe("");
}

let supportChatId = "";
let dashboardChatId = "";

describe("Pi questions and conversations", () => {
  test("await_program: the development panel asks with each input template in its placement and gets typed answers and a Cancel", async () => {
    const tab = await application();
    const page = tab.pw;
    try {
      await panelOnNewChat(tab);
      for (const scenario of SCENARIOS) {
        const { name, placement } = scenario;
        await sendPrompt(tab, `Ask with ${name}.`);
        let selector = await question(tab, placement);
        if (name === "Form") {
          // The snapshot reopens the same held question after document teardown; the turn still runs.
          await page.reload();
          await embeddedPanel(tab);
          selector = await question(tab, placement);
          expect(await page.locator(`${PANEL} [data-helm-action="abort"]`).count()).toBe(1);
        }
        if (typeof placement === "object") {
          await expect.poll(() => page.locator("#named-copy form").count()).toBe(1);
          expect(await page.locator(`${PANEL} [data-question-card]`).textContent()).toContain(
            "answer",
          );
        }
        await completeInput(page, selector, scenario);
        const submit = page.locator(selector).getByRole("button", { name: "Submit", exact: true });
        if (name === "Form") await refusedOnce(page, selector, () => submit.click());
        await submit.click();
        await untilReply(tab, `${name}: answered.`);
        if (typeof placement === "object") {
          await tab.untilText("#named-answer", "Answer fallback");
          await tab.untilText("#named-copy", "Copy fallback");
        }
      }
      await sendPrompt(tab, `Ask with ${CANCEL_SCENARIO.name}.`);
      const selector = await question(tab, "chat");
      await page.locator(selector).getByRole("button", { name: "Cancel", exact: true }).click();
      await untilReply(tab, "Form cancel: user.");
      assertProvider(provider!);
      expect(tab.errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 600_000);

  test("ask_questions: the panel's tool card shows the choices form; it survives a reload, answers by keyboard and skips, each resuming the same turn", async () => {
    const tab = await application();
    const page = tab.pw;
    // The open choices form; an answered card keeps no form.
    const card = `${PANEL} [data-question-card] [data-question]:has(form)`;
    try {
      await panelOnNewChat(tab);
      await sendPrompt(tab, CHOICES_PROMPT);
      await question(tab, "chat");
      // The snapshot reopens the held question after document teardown.
      await page.reload();
      await embeddedPanel(tab);
      await question(tab, "chat");
      const form = page.locator(card);
      expect(await form.textContent()).toContain("Earthy tones");
      // Keyboard only, one question per page: an arrow chooses a radio without moving on and Enter
      // moves on; letters toggle boxes; Enter on the last page's typed answer sends.
      const open = (at: number) => form.locator(`[data-choices-question="${String(at)}"]`);
      await open(0).getByLabel("Warm (recommended)", { exact: true }).focus();
      await page.keyboard.press("ArrowDown");
      await expect
        .poll(() => open(0).getByLabel("Minimal", { exact: true }).isChecked())
        .toBe(true);
      expect(await open(0).getAttribute("data-pos")).toBe("current");
      await page.keyboard.press("Enter");
      await expect.poll(() => open(1).getAttribute("data-pos")).toBe("current");
      await page.keyboard.press("a");
      await page.keyboard.press("b");
      await expect.poll(() => open(1).getByLabel("About", { exact: true }).isChecked()).toBe(true);
      await page.keyboard.press("Enter");
      // Focus moves into the open page: here its only row, the typed answer.
      await expect.poll(() => open(2).getAttribute("data-pos")).toBe("current");
      await page.keyboard.type("Dark mode");
      await page.keyboard.press("Enter");
      await untilReply(tab, CHOICES_REPLY);
      expect(await page.locator(card).count()).toBe(0);
      // The answered call's row keeps the summary.
      await expect
        .poll(() => page.locator(`${PANEL} [data-question-resolution] li`).allTextContents())
        .toEqual(["Minimal", "Home", "About", "Dark mode"]);

      await sendPrompt(tab, SKIP_PROMPT);
      await question(tab, "chat");
      await page.locator(card).getByRole("button", { name: "Use your defaults" }).focus();
      await page.keyboard.press("Enter");
      await untilReply(tab, SKIP_REPLY);
      assertProvider(provider!);
      expect(tab.errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 600_000);

  test("await_program with template: one call shows a Form in the tool card with a textarea, the plan's radios and Cancel; the answer resumes the same turn and the form ends", async () => {
    const tab = await application();
    const page = tab.pw;
    try {
      await panelOnNewChat(tab);
      await sendPrompt(tab, ONE_CALL_PROMPT);
      const form = page.locator(await question(tab, "chat"));
      const name = form.getByLabel("name", { exact: true });
      expect(await name.evaluate((element) => element.tagName)).toBe("TEXTAREA");
      expect(await form.getByRole("radio").count()).toBe(2);
      expect(await form.getByRole("button", { name: "Cancel", exact: true }).count()).toBe(1);
      await name.fill("Ada Lovelace");
      // The radio input is visually hidden: focus it and press Space.
      await form.getByLabel("pro", { exact: true }).focus();
      await page.keyboard.press("Space");
      await expect.poll(() => form.getByLabel("pro", { exact: true }).isChecked()).toBe(true);
      await form.getByRole("button", { name: "Submit", exact: true }).click();
      await untilReply(tab, ONE_CALL_REPLY);
      expect(await page.locator(`${PANEL} [data-question-card] form`).count()).toBe(0);
      assertProvider(provider!);
      expect(tab.errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 600_000);

  test("typing on Pi: a steer waits behind a held named-mount question, which keeps waiting, and reaches the model after the answer; a Stop removes an open choices question", async () => {
    const tab = await application();
    const page = tab.pw;
    const steered = () => provider!.requests.filter((request) => request.prompt === STEER_TEXT);
    try {
      await panelOnNewChat(tab);
      await sendPrompt(tab, NAMED_WAIT_PROMPT);
      const named = await question(tab, { name: "answer" });
      // Pi is running, so the composer sends a steer; Pi queues it behind the held call.
      await sendPrompt(tab, STEER_TEXT);
      await tab.until(
        "the steer never waited in Pi's queue",
        (at) => document.querySelector(at) !== null,
        `${PANEL} [data-helm-queued="steer"]`,
      );
      expect(steered()).toEqual([]);
      expect(await page.locator(`${named} form`).count()).toBe(1);
      await page.locator(named).getByLabel("Amount", { exact: true }).fill("42");
      await page.locator(named).getByRole("button", { name: "Submit", exact: true }).click();
      await untilReply(tab, STEER_REPLY);
      await tab.untilText("#named-answer", "Answer fallback");
      expect(steered().map(({ prompt, step }) => ({ prompt, step }))).toEqual([
        { prompt: STEER_TEXT, step: 0 },
      ]);

      await sendPrompt(tab, STOP_PROMPT);
      await question(tab, "chat");
      await page.locator(`${PANEL} [data-helm-action="abort"]`).click();
      await tab.until(
        "the stopped turn kept its question",
        (at) =>
          document.querySelector(`${at} [data-question-card] form`) === null &&
          document.querySelector(at)?.getAttribute("data-connection") !== "running",
        PANEL,
      );
      assertProvider(provider!);
      expect(tab.errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 600_000);

  test("onAsk: the run's choices show in the page-host modal without onAsk; the application mounts the run's form question; the page host shows no copy; the answer saves the program", async () => {
    const tab = await application();
    try {
      await tab.untilText("#refunds-fallback", "No form yet", 120_000);
      await tab.pw.locator("#refunds-generate").click();
      // A run's choices question is never delivered to onAsk: the page host shows it.
      await tab.until(
        "the choices modal never mounted",
        (at) => document.querySelector(`${at} form`) !== null,
        DIALOG,
        180_000,
      );
      const dialog = tab.pw.locator(DIALOG);
      expect(await dialog.textContent()).toContain(CADENCE.question);
      expect(
        await tab.page.evaluate(
          () => (globalThis as unknown as { __journeys: { asks: number } }).__journeys.asks,
        ),
      ).toBe(0);
      await dialog.getByLabel("Weekly (recommended)", { exact: true }).focus();
      await tab.pw.keyboard.press("Space");
      await dialog.getByRole("button", { name: "Done", exact: true }).click();
      await tab.until(
        "the application never mounted the question form",
        (at) => document.querySelector(at) !== null,
        "#refunds-form form",
        180_000,
      );
      const probe = () =>
        tab.page.evaluate(() => {
          const page = (
            globalThis as unknown as {
              __journeys: {
                asks: number;
                started: unknown;
                question(): { closed(): boolean } | undefined;
              };
            }
          ).__journeys;
          return {
            asks: page.asks,
            closed: page.question()?.closed() ?? null,
            started: page.started as Json | null,
          };
        });
      const asking = await probe();
      expect(asking).toMatchObject({
        asks: 1,
        closed: false,
        started: { ok: true, runId: expect.any(String) },
      });
      expect(await statusOf(tab, "refunds")).toMatchObject({
        ok: true,
        asking: true,
        run: { runId: asking.started!.runId, status: "running" },
      });
      // The onAsk claim hides every other copy: no page-host modal.
      expect(await tab.count(DIALOG)).toBe(0);

      await tab.pw.locator("#refunds-form").getByLabel("Amount", { exact: true }).fill("42");
      await tab.pw
        .locator("#refunds-form")
        .getByRole("button", { name: "Submit", exact: true })
        .click();
      await tab.untilText("#refunds-mount #refunds-shown", "Refunds over 42", 180_000);
      expect(
        await poll(
          "the run never settled",
          () => statusOf(tab, "refunds"),
          (status) => status?.run?.status === "settled",
          180_000,
        ),
      ).toMatchObject({ asking: false, run: { runId: asking.started!.runId } });
      // The question closed: the application's mount renders nothing; onAsk ran once.
      await tab.until(
        "the answered form never unmounted",
        (at) => document.querySelector(at)?.children.length === 0,
        "#refunds-form",
      );
      expect(await probe()).toMatchObject({ asks: 1, closed: true });
      assertProvider(provider!);
      expect(tab.errors).toEqual([]);
    } finally {
      await tab.page.close();
    }
  }, 600_000);

  test("an application chat asks with a Wizard in a dialog of the page and fills the summary target its named mount renders", async () => {
    const tab = await application();
    const page = tab.pw;
    try {
      await untilComposer(tab, SUPPORT);
      await tab.untilText("#summary-fallback", "No summary yet");
      supportChatId = (await transcriptOf(tab, SUPPORT)).id!;
      expect(supportChatId).toEqual(expect.any(String));
      await sendIn(tab, SUPPORT, SUPPORT_PROMPT);

      await tab.until(
        "the Wizard dialog never mounted",
        (at) => document.querySelector(`${at} form`) !== null,
        DIALOG,
        180_000,
      );
      expect((await transcriptOf(tab, SUPPORT)).user).toEqual([
        expect.stringContaining(SUPPORT_PROMPT),
      ]);
      await page.locator(DIALOG).getByLabel("Amount", { exact: true }).fill("42");
      await page.locator(DIALOG).getByRole("button", { name: "Submit", exact: true }).click();

      await untilChatReply(tab, SUPPORT, SUPPORT_REPLY);
      await tab.untilText("#summary #summary-amount", "Orders over 42", 120_000);
      expect(ids.summary).not.toBe("");
      await expectSupportTranscript(tab, supportChatId);
      assertProvider(provider!);
      expect(tab.errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 600_000);

  test("a program chat's first send generates on the empty named mount; the page saves the program", async () => {
    const tab = await application();
    try {
      await tab.untilText("#dashboard-fallback", "No dashboard yet", 120_000);
      await untilComposer(tab, DASHBOARD);
      expect(await transcriptOf(tab, DASHBOARD)).toEqual({
        id: "",
        user: [],
        helm: [],
        tools: [],
        stop: false,
      });

      await sendIn(tab, DASHBOARD, DASHBOARD_PROMPT);
      await tab.untilText("#dashboard #dashboard-amount", "Orders over 10", 180_000);
      dashboardChatId = (await transcriptOf(tab, DASHBOARD)).id!;
      expect(dashboardChatId).not.toBe("");
      await expectDashboardTranscript(tab, dashboardChatId);
      await poll(
        "the generation run never settled",
        () => statusOf(tab, "dashboard"),
        (status) => status?.ok === true && status.run?.status === "settled",
      );
      expect(await statusOf(tab, "dashboard")).toMatchObject({
        ok: true,
        programId: ids.dashboard,
        persistence: "ephemeral",
      });

      const saved = await tab.page.evaluate(async () => {
        const handle = (
          globalThis as unknown as {
            __journeys: { dashboard(): { save(): Promise<unknown> } | undefined };
          }
        ).__journeys.dashboard();
        return handle === undefined ? null : ((await handle.save()) as Record<string, unknown>);
      });
      expect(saved, JSON.stringify(saved)).toMatchObject({
        ok: true,
        programId: ids.dashboard,
        savedHead: expect.any(String),
      });
      expect(await statusOf(tab, "dashboard")).toMatchObject({ ok: true, persistence: "durable" });
      assertProvider(provider!);
      expect(tab.errors).toEqual([]);
    } finally {
      await tab.page.close();
    }
  }, 600_000);

  test("after a restart both chats reopen by name without asking the model; the saved dashboard renders and the ephemeral summary has ended", async () => {
    expect(supportChatId).not.toBe("");
    expect(dashboardChatId).not.toBe("");
    const requests = provider!.requests.length;
    await stop();
    await closeRuntime!();
    closeRuntime = undefined;
    const restarted = await startSurfacesRuntime(fixture!, provider!);
    closeRuntime = restarted.close;
    // The journeys edited no application source.
    await waitForServed(restarted.lane, 0);
    url = restarted.lane.runtime.browserUrl;
    const tab = await application();
    try {
      await tab.until(
        "the support chat never reopened",
        ([at, id]) =>
          document.querySelector(at)?.getAttribute("data-conversation-transcript") === id,
        [SUPPORT, supportChatId] as const,
        120_000,
      );
      await expectSupportTranscript(tab, supportChatId);
      await tab.untilText("#summary-fallback", "No summary yet", 120_000);
      await tab.until(
        "the dashboard chat never reopened",
        ([at, id]) =>
          document.querySelector(at)?.getAttribute("data-conversation-transcript") === id,
        [DASHBOARD, dashboardChatId] as const,
        120_000,
      );
      await expectDashboardTranscript(tab, dashboardChatId);
      await tab.untilText("#dashboard #dashboard-amount", "Orders over 10", 120_000);
      expect(await statusOf(tab, "dashboard")).toMatchObject({
        ok: true,
        programId: ids.dashboard,
        persistence: "durable",
      });
      // One named chat in the application's list; program chats are not application chats.
      expect(
        await tab.page.evaluate(async () => {
          const installed = (
            globalThis as unknown as Record<
              symbol,
              { conversations: { list(): Promise<readonly { id: string; name?: string }[]> } }
            >
          )[Symbol.for("karst.conversations.v1")]!;
          return (await installed.conversations.list()).map(({ id, name }) => ({ id, name }));
        }),
      ).toEqual([{ id: supportChatId, name: "support" }]);
      // Restoring the transcripts asked the model nothing.
      expect(provider!.requests.length).toBe(requests);
      assertProvider(provider!);
      expect(tab.errors).toEqual([]);
    } finally {
      await tab.page.close();
    }
  }, 600_000);

  test("the application chat's typed message answers its open choices question: the tool line shows the words, and the model receives them once, as the call's result", async () => {
    const tab = await application();
    try {
      await untilComposer(tab, SUPPORT);
      await sendIn(tab, SUPPORT, TYPED_PROMPT);
      await tab.until(
        "the choices form never mounted",
        (at) => document.querySelector(`${at} [data-question-card] form`) !== null,
        SUPPORT,
        180_000,
      );
      // <CompactChat> sends `queue`; the question takes the text instead of the host queue.
      await sendIn(tab, SUPPORT, TYPED_TEXT);
      await untilChatReply(tab, SUPPORT, TYPED_REPLY);
      expect(await tab.text(`${SUPPORT} [data-question-reply]`)).toBe(`You replied: ${TYPED_TEXT}`);
      const shown = await transcriptOf(tab, SUPPORT);
      expect(shown.user.at(-1)).toContain(TYPED_PROMPT);
      expect(shown.user.filter((text) => text.includes(TYPED_TEXT))).toEqual([]);
      expect(shown.tools.at(-1)).toBe("ask_questions:completed");
      // A second delivery would be a request whose last user message is the typed text, which no
      // script answers.
      assertProvider(provider!);
      expect(tab.errors).toEqual([]);
    } finally {
      await tab.page.close();
    }
  }, 600_000);
});
