/**
 * The classifier's questions as forms in headless Chrome.
 *
 * 1. The development panel: a new collection's fields form shows prefilled; the user renames the
 *    collection in the form; the fields form, the pages form and Approve save the collection in
 *    three answers.
 * 2. An interactive `handle.generate` run whose classifier turn ties: `onAsk` gets the classifier question, the
 *    application mounts it with `<Program question={ask} />`, no page-host copy shows, and the
 *    picked option resumes the classifier, which saves the program into the named mount.
 * 3. Last, because it restarts the service: an application chat's classifier question survives a
 *    service restart (the pinned Pi's session file holds the record), and its `classifier_answer`
 *    resumes the turn. No browser.
 *
 * Lower layers own the rest: chat edits of an open form (`classifier-controller`, `classifier-forms`,
 * `helm-session-set`, assistant `panel` and `conversations`), reload, Stop, superseding and
 * stale-schema endings of a waiting run (`program-generation`, assistant `conversations`),
 * and portalled lists beside the shared catalog Dialog (`chat-and-question-browser`).
 *
 * Real: the project runtime, the installed `karst/helm` and `karst/programs` built
 * from workspace source, the classifier controller with the built catalog, the pinned Pi (it records classifier
 * turns; the project route `classifier-only` asks it nothing), and Chrome. Scripted: the classifier's remote answers.
 * One runtime and one browser for the file; each browser case opens its own page, and the last case
 * restarts the runtime once.
 *
 * Browser and host code come from the generated runtime fixture; test global setup rebuilds it
 * when its sources changed.
 */
import { afterAll, expect, test } from "vitest";
import type { Page } from "playwright";
import { ownHelmClassifierRecordV1, type HelmClassifierRecordV1 } from "@karst/chat/protocol";
import { type ClassifierQuestion } from "@karst/classifier/client";
import {
  gatewayPort,
  openConversationTab,
  type ConversationTab,
} from "./helpers/conversation-tab.js";
import {
  browserClient,
  cleanupLifecycle,
  ruledClassifier,
  scriptedClassifier,
  stop,
  waitForServed,
  type ClassifierRule,
  type Lane,
} from "./helpers/program-lifecycle.js";
import { observedNodes } from "./helpers/page-observation-probe.js";
import {
  chromium,
  cleanupSurfaces,
  embeddedPanel,
  openTab,
  PANEL,
  poll,
  sendPrompt,
  startConversationProvider,
  startSurfacesRuntime,
  surfacesFixture,
  type ConversationProvider,
  type PwBrowser,
  type SurfacesFixture,
  type Tab,
} from "./helpers/program-surfaces.js";

type Json = Record<string, any>;

let browser: PwBrowser | undefined;
let provider: ConversationProvider | undefined;
let closeRuntime: (() => Promise<void>) | undefined;
let lane: Lane;
let fixture: SurfacesFixture;
let conversations: ConversationTab | undefined;

const SCHEMA = `import { collection } from "karst/db";
export const Projects = collection("projects", {
  title: { type: "text", required: true },
  status: { type: "enum", values: ["active", "archived"], required: true },
  owner: { type: "text" },
});
`;

const RUN_PROMPT = "A projects list the application places";

/**
 * The application: App's Router table serves Home at `/` (CRUD pages join the table); Home is a
 * named mount whose interactive generate hands its questions to `onAsk`.
 */
// This UI fixture exposes native handles through a browser-global test probe.
const APP = `"use esm";
import "./App.css";
import { createRouter } from "@solidjs/router";
import { createSignal, Show } from "solid-js";
import { Program, type ProgramHandle, type RunQuestion } from "karst/programs";
// Template fills need karst/catalog in the installed bundle (KST_PROGRAM_IMPORT_NOT_BINDABLE otherwise).
import { Badge } from "karst/catalog";
// The run case reads the handle, onAsk calls, the issued question and the generate answer from the page.
const probe = { asks: [] as string[], started: null as unknown, handle: (): ProgramHandle | undefined => undefined,
  question: (): RunQuestion | undefined => undefined };
function Home() {
  // Published at render: a load-time globalThis write in a module the server never loads is KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE.
  (globalThis as unknown as { __runQuestions?: typeof probe }).__runQuestions = probe;
  const [handle, setHandle] = createSignal<ProgramHandle>();
  const [question, setQuestion] = createSignal<RunQuestion>();
  probe.handle = handle;
  probe.question = question;
  const start = () => {
    void handle()?.generate(${JSON.stringify(RUN_PROMPT)}, { onAsk: (ask: RunQuestion) => { probe.asks = [...probe.asks, ask.kind]; setQuestion(ask); } })
      .then((result) => { probe.started = result; });
  };
  return <main><h1 id="app-title">Projects</h1><Badge>classifier</Badge>
    <button id="ask-generate" onClick={start}>Generate</button>
    <div id="ask-mount"><Program name="ask" ref={setHandle} fallback={<p id="ask-fallback">No list yet</p>} /></div>
    <div id="ask-form"><Show when={question()}>{(ask) => <Program question={ask()} />}</Show></div>
  </main>;
}
const Router = createRouter({ routes: [{ path: "/", component: Home }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }
`;

// ---- the classifier, scripted ----

/** The panel case's answers: CRUD, and the collection's name and fields. */
const RULES: readonly ClassifierRule[] = [
  [/^Does the latest request ask for this building block: CRUD \(/u, true],
  [/which phrase of the request names the kind of record the collection stores/u, /^"notes"$/u],
  [/does it ask for a field called "(?:title|due date)"/u, true],
  [/with a field "title" \(title\): which kind/u, "text"],
  [/with a field "due date" \(dueDate\): which kind/u, "date"],
];
const asked: string[] = [];
const panelClassifier = scriptedClassifier(
  ruledClassifier(RULES, () => "new"),
  asked,
);

const FIELD = (name: string) => new RegExp(`the field ${name}\\b`, "u");

/**
 * The run case's answers: the request is RecordList of projects alone; its title field ties
 * between title and owner (0.45 each, within the classifier's tie margin), its detail field is status, and
 * other questions take the first of `new`, `nothing`, `none`, `end`, or the first option.
 */
function runAnswer(question: ClassifierQuestion): Json {
  if (question.type === "noul") {
    return {
      type: "noul",
      noul: /^Does the latest request ask for this building block: RecordList of projects\b/u.test(
        question.instructions,
      )
        ? 1
        : 0,
    };
  }
  const keys = Object.keys(question.criteria);
  if (
    /RecordList of projects: The field shown as each record's title/u.test(question.instructions)
  ) {
    const tied = keys.filter((key) =>
      [FIELD("title"), FIELD("owner")].some((pattern) =>
        pattern.test(question.criteria[key] ?? ""),
      ),
    );
    if (tied.length !== 2) throw new Error(`no title tie in ${JSON.stringify(question)}`);
    const rest = 0.1 / (keys.length - 2);
    return {
      type: "choice",
      choice: tied[0]!,
      confidence: 0.45,
      probabilities: Object.fromEntries(keys.map((key) => [key, tied.includes(key) ? 0.45 : rest])),
    };
  }
  const chosen = /RecordList of projects: The field shown as each record's detail/u.test(
    question.instructions,
  )
    ? keys.find((key) => FIELD("status").test(question.criteria[key] ?? ""))
    : (["new", "nothing", "none", "end"].find((key) => keys.includes(key)) ?? keys[0]);
  if (chosen === undefined) throw new Error(`no option in ${JSON.stringify(question)}`);
  return {
    type: "choice",
    choice: chosen,
    confidence: 1,
    probabilities: Object.fromEntries(keys.map((key) => [key, key === chosen ? 1 : 0])),
  };
}

/** The run case's request (also on its resumed turn) gets `runAnswer`; every other request the panel rules. */
const classifierClient = {
  egressAvailable: true,
  fetch: async (url: unknown, init?: RequestInit) => {
    const request = JSON.parse(init!.body as string) as {
      state?: { latest_message?: string };
      questions: Record<string, ClassifierQuestion>;
    };
    if (request.state?.latest_message !== RUN_PROMPT)
      return await panelClassifier.fetch!(url as never, init);
    const answers = Object.fromEntries(
      Object.entries(request.questions).map(([id, question]) => [id, runAnswer(question)]),
    );
    return new Response(
      JSON.stringify({
        model: "jev-1.13.0",
        answers,
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
      { status: 200 },
    );
  },
} as const;

let stack: Promise<void> | undefined;
/** The file's one runtime and browser, started by the first case (`waitForServed` polls inside a test). */
const ready = () =>
  (stack ??= (async () => {
    provider = await startConversationProvider();
    fixture = await surfacesFixture(
      {
        "src/app.tsx": APP,
        "src/schema.ts": SCHEMA,
        "src/App.css": '@import "tailwindcss";\n@import "karst/catalog/theme.css";\n',
      },
      {},
      { builtCatalog: true },
    );
    const started = await startSurfacesRuntime(fixture, provider, { classifierClient });
    closeRuntime = started.close;
    lane = started.lane;
    await waitForServed(lane, 0);
    browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  })());

afterAll(async () => {
  conversations?.close();
  await browser?.close();
  await cleanupLifecycle();
  await closeRuntime?.();
  await provider?.close();
  await cleanupSurfaces();
}, 120_000);

/** The open classifier question's form under `scope`: the newest record's. */
const openForm = (scope: string) =>
  `${scope} [data-classifier-question][data-classifier-open] [data-classifier-form-turn]`;

/**
 * Waits until the open question under `scope` is a `kind` form asking `question`; returns its
 * selector, bound to that record's turn.
 */
async function nextForm(
  tab: Tab,
  scope: string,
  kind: "input" | "confirm",
  question: string,
): Promise<string> {
  const at = openForm(scope);
  await tab.until(
    `no open ${kind} form asking ${question}`,
    ([selector, form, text]) => {
      const element = document.querySelector(selector);
      return (
        element !== null &&
        element.getAttribute("data-classifier-form") === form &&
        element
          .closest("[data-classifier-question]")
          ?.querySelector("[data-classifier-question-text]")?.textContent === text &&
        element.querySelector("form") !== null
      );
    },
    [at, kind, question] as const,
    120_000,
  );
  const turn = await tab.page.evaluate(
    (selector) => document.querySelector(selector)!.getAttribute("data-classifier-form-turn")!,
    at,
  );
  return `${scope} [data-classifier-form-turn="${turn}"]`;
}

/** The value of each `Field name` input of the form at `at`. */
const fieldNames = (page: Page, at: string) =>
  page
    .locator(at)
    .getByLabel("Field name", { exact: true })
    .evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value));

/** The text of every accepted source file that declares collection `name`. */
async function collectionSource(name: string): Promise<string[]> {
  const loaded = await lane.history.loadAcceptedRevision(lane.history.accepted()!);
  if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
  return loaded.material.source.files
    .map((file) => new TextDecoder().decode(file.bytes))
    .filter((text) => text.includes(`collection("${name}"`));
}

test("the panel builds a collection in two answers, with the name the user typed into the fields form", async () => {
  await ready();
  const tab = await openTab(browser!, lane.runtime.browserUrl);
  const page = tab.page as unknown as Page;
  try {
    await embeddedPanel(tab);
    const before = lane.session.acceptedSnapshot().head.seq;
    const runningRelease = await page
      .locator("[data-project-application]")
      .getAttribute("data-project-version");
    expect(runningRelease).toMatch(/^b3:[0-9a-f]{32}$/u);
    await sendPrompt(tab, "Add a notes collection with title and due date.");

    // The fields form, prefilled with what the classifier inferred; the user renames the collection.
    const fields = await nextForm(tab, PANEL, "input", "Name the new collection and its fields");
    expect(
      await page.locator(fields).getByLabel("Collection name", { exact: true }).inputValue(),
    ).toBe("notes");
    expect(await fieldNames(page, fields)).toEqual(["title", "dueDate"]);
    await page.locator(fields).getByLabel("Collection name", { exact: true }).fill("My Notes");

    // Answer 1: the fields. Answer 2: Approve; CRUD asks no pages form.
    await page.locator(fields).getByRole("button", { name: "Submit", exact: true }).click();
    const review = await nextForm(tab, PANEL, "confirm", "Review the new collection myNotes");
    // The review's wording is classifier-collection-questions.test.ts's; here the typed name and the fields reach it.
    expect(await page.locator(review).textContent()).toContain(
      "myNotes with title (text), dueDate (date)",
    );
    expect(lane.session.acceptedSnapshot().head.seq).toBe(before);
    await page.locator(review).getByRole("button", { name: "Approve", exact: true }).click();

    await tab.until(
      "the collection was never saved",
      (at) => {
        const records = [...document.querySelectorAll(`${at} [data-helm-message="classifier"]`)];
        return records.at(-1)?.getAttribute("data-classifier-next") === "done";
      },
      PANEL,
      120_000,
    );
    // The request bubble shows the user's words; page context travels typed beside them.
    expect(
      await tab.page.evaluate(
        (at) =>
          [...document.querySelectorAll(`${at} [data-classifier-request]`)].map(
            (bubble) => bubble.textContent ?? "",
          ),
        PANEL,
      ),
    ).toEqual(["Add a notes collection with title and due date.", "Submitted the form", "Approve"]);
    expect(lane.session.acceptedSnapshot().head.seq).toBe(before + 1);
    const [source, ...others] = await collectionSource("myNotes");
    expect(others).toEqual([]);
    expect(source).toMatch(/dueDate: \{ type: "date" \}/u);
    expect(await tab.count(openForm(PANEL))).toBe(0);
    expect(tab.errors).toEqual([]);
  } catch (error) {
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\nThe classifier asked: ${JSON.stringify(asked.slice(-40))}`,
      { cause: error },
    );
  } finally {
    await page.close();
  }
}, 600_000);

/** The page's probe: the kinds onAsk received, the issued question's `closed()`, the generate answer. */
function probeOf(
  tab: Tab,
): Promise<{ asks: string[]; closed: boolean | null; started: Json | null }> {
  return tab.page.evaluate(() => {
    const probe = (
      globalThis as unknown as {
        __runQuestions?: {
          asks: string[];
          started: unknown;
          question(): { closed(): boolean } | undefined;
        };
      }
    ).__runQuestions!;
    const question = probe.question();
    return {
      asks: probe.asks,
      closed: question === undefined ? null : question.closed(),
      started: probe.started as Json | null,
    };
  });
}

/** The mount's handle `status()`, read in the page. */
function statusOf(tab: Tab): Promise<Json | null> {
  return tab.page.evaluate(async () => {
    const handle = (
      globalThis as unknown as {
        __runQuestions?: { handle(): { status(): Promise<unknown> } | undefined };
      }
    ).__runQuestions?.handle();
    return handle === undefined ? null : ((await handle.status()) as Record<string, unknown>);
  });
}

test("onAsk: an interactive run's classifier question mounts where the application places it, and the picked option saves the program", async () => {
  await ready();
  const tab = await openTab(browser!, lane.runtime.browserUrl);
  const page = tab.page as unknown as Page;
  try {
    await tab.untilText("#app-title", "Projects", 120_000);
    await tab.untilText("#ask-fallback", "No list yet", 120_000);
    await page.locator("#ask-generate").click();
    await tab.until(
      "the application never mounted the classifier form",
      (at) => document.querySelector(at) !== null,
      "#ask-form [data-classifier-form-turn] form",
      180_000,
    );
    const form = page.locator("#ask-form [data-classifier-form-turn]");
    expect(await tab.text("#ask-form [data-classifier-question-text]")).toMatch(/title/u);
    const asking = await probeOf(tab);
    expect(asking).toMatchObject({
      asks: ["classifier"],
      closed: false,
      started: { ok: true, runId: expect.any(String) },
    });
    const runId = asking.started!.runId as string;
    expect(await statusOf(tab)).toMatchObject({
      ok: true,
      asking: true,
      head: null,
      run: { runId, status: "running" },
    });
    // The onAsk claim hides every other copy: no page-host modal.
    expect(await tab.count("[data-classifier-question-dialog]")).toBe(0);
    expect(await form.getAttribute("data-classifier-form")).toBe("pick");
    expect(
      (
        await tab.page.evaluate(() =>
          [...document.querySelectorAll<HTMLInputElement>('#ask-form input[type="radio"]')].map(
            (input) => input.labels?.[0]?.textContent ?? "",
          ),
        )
      ).sort(),
    ).toEqual(["owner", "title"]);
    // The radio input is visually hidden; its label is what a user clicks.
    await form
      .locator("label")
      .filter({ hasText: /^title$/u })
      .click();
    await form.getByRole("button", { name: "Submit", exact: true }).click();

    const settled = await poll(
      "the run never settled",
      () => statusOf(tab),
      (value) => value?.run?.status === "settled",
      180_000,
    );
    expect(settled).toMatchObject({
      asking: false,
      head: expect.any(String),
      run: { runId, settledRevisionId: settled!.head },
    });
    await tab.until(
      "the program never replaced its fallback",
      (at) =>
        document.querySelector(`${at} #ask-fallback`) === null &&
        (document.querySelector(at)?.children.length ?? 0) > 0,
      "#ask-mount",
      120_000,
    );
    await tab.until(
      "the answered form never unmounted",
      (at) => document.querySelector(at) === null,
      "#ask-form [data-classifier-form-turn] form",
    );
    expect(await probeOf(tab)).toMatchObject({ asks: ["classifier"], closed: true });
    // Runtime tracking: the saved program's output resolves to its own source
    // in its program basis, beside the project's own elements.
    const version = await page
      .locator("[data-project-application]")
      .getAttribute("data-project-version");
    const seen = await tab.page.evaluate(observedNodes, {
      selectors: ["#app-title", "#ask-mount *"],
      all: true,
    });
    const programBases = seen.bases.filter((basis) => basis.startsWith("program mpr1_b3:"));
    expect(seen.bases).toEqual([version, ...programBases]);
    expect(programBases).toHaveLength(1);
    expect(seen.nodes["#app-title 0"]).toMatchObject({
      kind: "exact",
      at: expect.stringMatching(/^intrinsic Home\//u),
      basis: version,
    });
    const program = Object.entries(seen.nodes)
      .filter(([key]) => key.startsWith("#ask-mount *"))
      .map(([, row]) => row);
    expect(
      program.filter((row) => row.kind === "exact" && row.basis === programBases[0]).length,
    ).toBeGreaterThan(0);
    // Inside the mount, only the project's own <Program> use (its container) is project source.
    expect(
      program
        .filter((row) => row.kind === "exact" && row.basis !== programBases[0])
        .map((row) => row.at),
    ).toEqual(
      program
        .filter((row) => row.kind === "exact" && row.basis !== programBases[0])
        .map(() => expect.stringMatching(/^component-use Home\//u)),
    );
    expect(tab.errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 600_000);

const records = (state: ReturnType<ConversationTab["state"]>): HelmClassifierRecordV1[] =>
  state.messages.flatMap((message) =>
    message.role === "custom" && message.customType === "karst-classifier"
      ? [ownHelmClassifierRecordV1(message.details)]
      : [],
  );

/** One gateway client's conversation stream on the current runtime. */
async function conversationTab() {
  const port = gatewayPort(lane.runtime.browserUrl);
  return {
    port,
    tab: await openConversationTab(port, (await browserClient(lane.runtime.browserUrl)).clientId),
  };
}

// Restarts the service, so it runs last.
test("a chat's classifier question survives a service restart and its answer resumes the turn", async () => {
  await ready();
  const first = await conversationTab();
  conversations = first.tab;
  const created = await first.port.create(first.tab.clientId, {
    id: "create-1",
    kind: "app",
    name: "notes-chat",
    route: "classifier-only",
  });
  if (!created.ok) throw new Error(JSON.stringify(created.error));
  const id = created.conversationId;
  await expect.poll(() => first.tab.has(id), { timeout: 30_000 }).toBe(true);
  const sent = await first.port.command(first.tab.clientId, id, {
    id: "send-1",
    command: { type: "send", message: "Add a notes collection with a title." },
  });
  expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
  await expect
    .poll(
      () =>
        first.tab.state(id).classifierTurn === null && records(first.tab.state(id)).length === 1,
      { timeout: 90_000 },
    )
    .toBe(true);
  const [asked] = records(first.tab.state(id));
  expect(asked, JSON.stringify(asked)).toMatchObject({
    format: 3,
    pending: {
      question: "Name the new collection and its fields",
      form: {
        kind: "input",
        step: "fields",
        values: { name: "notes", fields: [{ name: "title", kind: "text" }] },
      },
    },
  });

  // The service stops and starts again on the same project.
  first.tab.close();
  conversations = undefined;
  const served = lane.session.acceptedSnapshot().head.seq;
  await stop();
  await closeRuntime?.();
  closeRuntime = undefined;
  const restarted = await startSurfacesRuntime(fixture, provider!, { classifierClient });
  closeRuntime = restarted.close;
  lane = restarted.lane;
  await waitForServed(lane, served);
  const second = await conversationTab();
  conversations = second.tab;
  await second.tab.subscribe(id);
  await expect.poll(() => second.tab.has(id), { timeout: 30_000 }).toBe(true);
  // The restored chat still asks the question: its newest record, unanswered.
  expect(records(second.tab.state(id))).toEqual([asked]);

  const before = second.tab.state(id);
  const answered = await second.port.command(second.tab.clientId, id, {
    id: "answer-1",
    expectedContextToken: before.contextToken ?? undefined,
    command: {
      type: "classifier_answer",
      turnId: asked!.turnId,
      answer: { value: asked!.pending!.form.kind === "input" ? asked!.pending!.form.values : null },
    },
  });
  expect(answered, JSON.stringify(answered)).toEqual({
    id: "answer-1",
    ok: true,
    command: "classifier_answer",
  });
  await expect
    .poll(
      () =>
        second.tab.state(id).classifierTurn === null && records(second.tab.state(id)).length === 2,
      { timeout: 90_000 },
    )
    .toBe(true);
  // The answering record carries the answer; the classifier resumed into CRUD's review.
  expect(records(second.tab.state(id))[1]).toMatchObject({
    request: "Submitted the form",
    answer: { turnId: asked!.turnId, answer: { value: { name: "notes" } } },
    pending: { question: "Review the new collection notes", form: { kind: "confirm" } },
  });
  // Classifier-only turns asked Pi's model nothing.
  expect(provider!.requests).toEqual([]);
  expect(provider!.failure).toBeUndefined();
}, 600_000);
