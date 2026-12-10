// Unified auth Stage 4 in Chrome: members' private programs on one named mount. A real `karst start
// --host 0.0.0.0` with its host child, the real Helm panel, the real `karst/programs` provider and
// `karst/chat`, and a real Pi on a scripted model. An author's program is what everyone sees until a
// member generates their own on the same mount; the member chats over it under the private network
// denial; a second member, a signed-out page and an author reach nothing of it by its real ids, and
// their feeds never name it; a reset gives the member the project's program back. One start, one
// Chrome, a fresh context per person. The cases run in order on one service, each continuing from the
// last.
//
// The model is scripted because a real provider costs money. Lower layers own every route's refusal
// over stub stores (`project-browser-service`, `project-accounts-routes`), the policy and the runner's
// denial matrix (`configuration-resolution`, `agent-bash-runner`) and the owner index (`program-ids`).
// This file proves the assembled product keeps those promises with ids a real run minted.
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Browser, BrowserContext, Page, Request } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startAuthProject, type AuthProject } from "./helpers/auth-project-start.js";
import {
  assertProvider,
  boundProgram,
  cleanupSurfaces,
  embeddedPanel,
  failFastOn,
  openTab,
  poll,
  sendIn,
  sendPrompt,
  startConversationProvider,
  surfacesFixture,
  transcriptOf,
  untilChatReply,
  untilComposer,
  untilReply,
  type ConversationProvider,
  type PromptScript,
  type PwBrowser,
  type Tab,
} from "../../project-service/test/helpers/program-surfaces.js";
import {
  addStreamMuxObserver,
  virtualStreams,
} from "../../browser-shell/test/helpers/stream-mux-observer.js";

const LAN_NAME = "lan-m.test";
const WAIT_MS = 60_000;
const RUN_MS = 180_000;
const MOUNT_NAME = "board";
const CHAT = "#board-chat [data-conversation-transcript]";
/** Marks a stream this test opened, which echoes the id it asked about; the record skips it. */
const PROBE_HEADER = "x-member-programs-probe";

const P = {
  open: "/__karst/program/open",
  status: "/__karst/program/status",
  call: "/__karst/program/call",
  update: "/__karst/program/update",
  updated: "/__karst/program/updated",
  stream: "/__karst/program/stream",
  release: "/__karst/program/release",
  generation: "/__karst/program/generation",
  generate: "/__karst/program/generate",
  repair: "/__karst/program/repair",
  retry: "/__karst/program/retry",
  cancel: "/__karst/program/cancel",
  save: "/__karst/program/save",
  releaseProgram: "/__karst/program/release-program",
  programs: "/__karst/program/programs",
  history: "/__karst/program/history",
  source: "/__karst/program/source",
  conversations: "/__karst/conversations",
  subscriptions: "/__karst/conversations/subscriptions",
} as const;

const PROJECT_LABEL = "project board";
const MEMBER_LABEL = "member board";
const MEMBER_EDITED = "member board, edited";

const PROJECT_PROMPT = "Build the shared board.";
const PROJECT_REPLY = "The shared board is ready.";
const MEMBER_PROMPT = "Build my own board.";
const MEMBER_REPLY = "Your board is ready.";
const CHAT_PROMPT = "Fetch the numbers, then relabel my board.";
const CHAT_REPLY = "Your board has its new label.";
const AUTHOR_CURL_PROMPT = "Fetch the numbers from the development chat.";
const AUTHOR_CURL_REPLY = "The numbers arrived.";
const VISITOR_PROMPT = "A signed-out visitor asks for a board.";
const LOOPBACK_BODY = "the loopback answered";

/** The application: a named mount, its real handle driven by the page's controls, and its chat. */
const FILES: Readonly<Record<string, string>> = {
  "src/app.tsx": `"use esm";
import { createSignal } from "solid-js";
import { Program, type ProgramHandle } from "karst/programs";
import { CompactChat } from "karst/chat";

export default function App() {
  const [handle, setHandle] = createSignal<ProgramHandle>();
  const [answer, setAnswer] = createSignal("");
  let prompt: HTMLInputElement | undefined;
  const show = (value: unknown) => setAnswer(JSON.stringify(value));
  return <main>
    <h1 id="app-title">Boards</h1>
    <input id="prompt" ref={(element) => { prompt = element; }} />
    <button id="generate" onClick={() => { void handle()?.generate(prompt?.value ?? "", { persistence: "durable" }).then(show); }}>Generate</button>
    <button id="reset" onClick={() => { void handle()?.reset().then(show); }}>Reset</button>
    <p id="answer">{answer()}</p>
    <section id="board"><Program name="${MOUNT_NAME}" ref={setHandle} fallback={<p id="board-empty">No board yet</p>} /></section>
    <section id="board-chat"><CompactChat conversation={handle()?.conversation} /></section>
  </main>;
}
`,
};

const programMain = (programId: string) => `karst-programs/${programId}/Main.tsx`;
const labelElement = (label: string) => `<span id="board-label">${label}</span>`;
const boardSource = (label: string) => `import { createSignal } from "solid-js";

export async function readBoard(): Promise<string> {
  "use server";
  return "read on the server";
}

export default function Main() {
  const [reply, setReply] = createSignal("");
  return <div>
    ${labelElement(label)}
    <button id="board-call" onClick={() => { void readBoard().then(setReply); }}>Read</button>
    <span id="board-reply">{reply()}</span>
  </div>;
}
`;

const ids = { project: "", member: "" };
let hits: string[] = [];
let loopback = "";
/** The rows of the member chat's refused `curl`, as the tool reported it to the model. */
let refusedRow: Record<string, any> | undefined;

/** A generation run: it reads which program the mount's name bound for it, and fills it. */
function boardRun(
  prompt: string,
  reply: string,
  label: string,
  id: () => string,
  capture: (programId: string) => void,
): PromptScript {
  return {
    prompt,
    steps: [
      boundProgram(MOUNT_NAME, capture),
      {
        kind: "call",
        name: "source_edit",
        get arguments() {
          return {
            files: [{ kind: "write", path: programMain(id()), source: boardSource(label) }],
          };
        },
        expectResult: (result) => expect(result.status, JSON.stringify(result)).toBe("saved"),
      },
      { kind: "text", chunks: [reply] },
    ],
  };
}

const SCRIPTS: readonly PromptScript[] = [
  boardRun(
    PROJECT_PROMPT,
    PROJECT_REPLY,
    PROJECT_LABEL,
    () => ids.project,
    (programId) => {
      ids.project = programId;
    },
  ),
  boardRun(
    MEMBER_PROMPT,
    MEMBER_REPLY,
    MEMBER_LABEL,
    () => ids.member,
    (programId) => {
      ids.member = programId;
    },
  ),
  {
    prompt: CHAT_PROMPT,
    steps: [
      {
        kind: "call",
        name: "bash",
        get arguments() {
          return { script: `curl -sS ${loopback}/from-member` };
        },
        expectResult: (result: Record<string, any>) => {
          [refusedRow] = result.rows as Record<string, any>[];
        },
      },
      {
        kind: "call",
        name: "source_edit",
        get arguments() {
          return {
            files: [
              {
                kind: "replace",
                path: programMain(ids.member),
                replacements: [
                  { oldText: labelElement(MEMBER_LABEL), newText: labelElement(MEMBER_EDITED) },
                ],
              },
            ],
          };
        },
        expectResult: (result) => expect(result.status, JSON.stringify(result)).toBe("saved"),
      },
      { kind: "text", chunks: [CHAT_REPLY] },
    ],
  },
  {
    prompt: AUTHOR_CURL_PROMPT,
    steps: [
      {
        kind: "call",
        name: "bash",
        get arguments() {
          return { script: `curl -sS ${loopback}/from-author` };
        },
        expectResult: (result: Record<string, any>) =>
          expect((result.rows as Record<string, any>[])[0], JSON.stringify(result)).toMatchObject({
            exitCode: 0,
            stdout: LOOPBACK_BODY,
          }),
      },
      { kind: "text", chunks: [AUTHOR_CURL_REPLY] },
    ],
  },
];

// ---- the stack ----

let project: AuthProject | undefined;
let provider: ConversationProvider;
let browser: Browser;
let origin: string;
const contexts: BrowserContext[] = [];
const target = createServer((request, response) => {
  hits.push(request.url ?? "");
  response.end(LOOPBACK_BODY);
});

beforeAll(async () => {
  target.listen(0, "127.0.0.1");
  await once(target, "listening");
  loopback = `http://127.0.0.1:${String((target.address() as AddressInfo).port)}`;
  provider = await startConversationProvider(SCRIPTS);
  failFastOn(() => provider.failure);
  const fixture = await surfacesFixture(FILES, {
    agent: { protocols: ["bash", "source-edit"] },
    auth: { enabled: true, signup: "open" },
  });
  project = await startAuthProject({ fixture, provider, lanName: LAN_NAME });
  ({ origin, browser } = project);
}, 240_000);

afterAll(async () => {
  await Promise.all(contexts.map((context) => context.close()));
  await project?.stop();
  await provider?.close();
  target.closeAllConnections();
  target.close();
  await cleanupSurfaces();
  failFastOn(undefined);
}, 120_000);

// ---- a person in their own browser context ----

interface Person {
  readonly name: string;
  readonly context: BrowserContext;
  readonly tab: Tab;
  readonly page: Page;
  /**
   * Every event-stream chunk any document of this context received: the stream mux carrier, whose
   * frames hold the feed's and the chat's bodies as JSON strings.
   */
  readonly feed: string[];
  /** Every text the mount's label showed, in any document of this context. */
  readonly labels: Set<string>;
  /** Every request this context's pages made on their own, including their ids. */
  readonly requests: Request[];
}

/**
 * Runs before the page's own code, so its transport keeps this `fetch`. Reports through bindings on
 * the context, so what one document saw outlives a reload.
 */
function recordInPage(): void {
  const record = globalThis as unknown as {
    __feedChunk(chunk: string): void;
    __boardLabel(label: string): void;
  };
  // An init script has no closure: this is `PROBE_HEADER`.
  const probe = "x-member-programs-probe";
  const original = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async (...args: Parameters<typeof fetch>) => {
    const response = await original(...args);
    const type = response.headers.get("content-type") ?? "";
    const probing = new Headers(args[1]?.headers).has(probe);
    if (type.includes("text/event-stream") && response.body !== null && !probing) {
      const reader = response.clone().body!.getReader();
      const decoder = new TextDecoder();
      void (async () => {
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) return;
            record.__feedChunk(decoder.decode(value));
          }
        } catch {
          /* the page closed this stream */
        }
      })();
    }
    return response;
  };
  new MutationObserver(() => {
    const label = document.getElementById("board-label")?.textContent;
    if (typeof label === "string" && label.length > 0) record.__boardLabel(label);
  }).observe(document, { childList: true, subtree: true, characterData: true });
}

async function person(name: string, url: string): Promise<Person> {
  const context = await browser.newContext();
  contexts.push(context);
  const feed: string[] = [];
  const labels = new Set<string>();
  const requests: Request[] = [];
  await context.exposeFunction("__feedChunk", (chunk: string) => feed.push(chunk));
  await context.exposeFunction("__boardLabel", (label: string) => labels.add(label));
  await addStreamMuxObserver(context);
  context.on("request", (request) => requests.push(request));
  const opener = { newPage: () => context.newPage() } as unknown as PwBrowser;
  const tab = await openTab(opener, url, recordInPage);
  return { name, context, tab, page: tab.page as unknown as Page, feed, labels, requests };
}

/** Submits the sign-in page, which navigates to `/`. */
async function submitPassword(who: Person, email: string): Promise<void> {
  await who.page.fill('#password-form input[name="email"]', email);
  await who.page.fill('#password-form input[name="password"]', `a long password for ${email}`);
  await who.page.click("#password-submit");
  await who.page.waitForURL(`${origin}/`);
}

async function signUp(name: string, email: string): Promise<Person> {
  const who = await person(name, `${origin}/__karst/sign-in`);
  await who.page.click('[data-mode="sign-up"]');
  await submitPassword(who, email);
  return who;
}

const showsEmpty = (who: Person) => who.tab.untilText("#board-empty", "No board yet", WAIT_MS);
const showsBoard = (who: Person, label: string, timeout = WAIT_MS) =>
  who.tab.untilText("#board-label", label, timeout);

/** Asks through the page's real provider, as the application's own control does. */
async function pressGenerate(who: Person, prompt: string): Promise<Record<string, any>> {
  await who.page.evaluate(() => {
    document.getElementById("answer")!.textContent = "";
  });
  await who.page.fill("#prompt", prompt);
  await who.page.click("#generate");
  return await answerOf(who);
}

async function answerOf(who: Person): Promise<Record<string, any>> {
  await who.tab.until(
    "the handle never answered",
    () => (document.getElementById("answer")?.textContent ?? "") !== "",
    undefined,
    WAIT_MS,
  );
  return JSON.parse((await who.tab.text("#answer"))!) as Record<string, any>;
}

// ---- requests the page's own code never makes ----

interface Answer {
  readonly status: number;
  // The bodies are several protocols' JSON; each assertion names what it reads.
  readonly body: any;
}

/**
 * A request from inside the page, so the browser attaches its cookie and `Origin`, under the release
 * headers its own last program request carried.
 */
async function send(
  who: Person,
  method: string,
  path: string,
  body?: unknown,
  extraHeaders: Readonly<Record<string, string>> = {},
): Promise<Answer> {
  const pageRequest = who.requests.filter((row) => row.url().endsWith(P.open)).at(-1);
  const released = Object.fromEntries(
    Object.entries(pageRequest?.headers() ?? {}).filter(([key]) => key.startsWith("x-karst")),
  );
  return await who.page.evaluate(
    async ([verb, at, payload, headers]) => {
      const client = document.documentElement.getAttribute("data-project-client") ?? "";
      const response = await fetch(at as string, {
        method: verb as string,
        headers: {
          ...(headers as Record<string, string>),
          "x-karst-project-client": client,
          ...(payload === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      });
      const text = await response.text();
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        /* a plain-text refusal stays as its text */
      }
      return { status: response.status, body: parsed };
    },
    [method, path, body, { ...released, ...extraHeaders }] as const,
  );
}

const post = (who: Person, path: string, body: unknown) => send(who, "POST", path, body);

/** The answer with the two ids a comparison varies written alike. */
const normalized = (answer: Answer, ...named: readonly string[]) =>
  named.reduce(
    (text, id) => text.replaceAll(id, "<id>"),
    JSON.stringify({ status: answer.status, body: answer.body }),
  );

const projectHead = async (admin: Person): Promise<string> => {
  const { body } = await post(admin, P.programs, { revision: 1 });
  const row = (body.programs as { programId: string; head: string }[]).find(
    ({ programId }) => programId === ids.project,
  );
  return row!.head;
};

const ABSENT_PROGRAM = "absent-board";
const ABSENT_ACTIVATION = "pa1_absent-activation";
const ABSENT_CONVERSATION = "00000000-0000-4000-8000-0000000000aa";

interface MemberProgramIds {
  readonly program: string;
  readonly activation: string;
  readonly conversation: string;
  readonly head: string;
  /** A real server call the member's page made, with its real entry and arguments. */
  readonly callBody: Record<string, unknown>;
}

/** Reads every route takes for any caller: nothing here can change the program. */
function readRoutes(input: {
  readonly program: string;
  readonly activation: string;
  readonly head: string;
  readonly callBody: Record<string, unknown>;
}): readonly (readonly [string, Record<string, unknown>])[] {
  const { program, activation, head, callBody } = input;
  return [
    [P.open, { revision: 1, programId: program }],
    [P.status, { revision: 1, programIds: [program] }],
    [P.generation, { revision: 1, programId: program }],
    [P.call, { ...callBody, activationId: activation }],
    [P.update, { revision: 1, activationId: activation }],
    [P.updated, { revision: 1, activationId: activation, revisionId: head }],
    [P.stream, { revision: 1, activationId: activation }],
  ];
}

/** The routes that would change the program, which a member may ask for on their own. */
function writeRoutes(input: {
  readonly program: string;
  readonly activation: string;
  readonly head: string;
}): readonly (readonly [string, Record<string, unknown>])[] {
  const { program, activation, head } = input;
  return [
    [P.generate, { revision: 1, programId: program, prompt: "Replace this board." }],
    [P.repair, { revision: 1, programId: program }],
    [P.retry, { revision: 1, programId: program }],
    [P.cancel, { revision: 1, programId: program }],
    [P.save, { revision: 1, programId: program, expectedHead: head }],
    [P.releaseProgram, { revision: 1, programId: program }],
    [P.release, { revision: 1, activationIds: [activation] }],
  ];
}

/** Each route answers `who` for the member's real ids as it answers for ids nothing holds. */
async function expectSameAsAbsent(
  who: Person,
  real: MemberProgramIds,
  routes: typeof readRoutes,
): Promise<void> {
  const present = routes({
    program: real.program,
    activation: real.activation,
    head: real.head,
    callBody: real.callBody,
  });
  const absent = routes({
    program: ABSENT_PROGRAM,
    activation: ABSENT_ACTIVATION,
    head: real.head,
    callBody: real.callBody,
  });
  for (const [index, [path, body]] of present.entries()) {
    const reached = await post(who, path, body);
    const nothing = await post(who, path, absent[index]![1]);
    // The call's entry id names the member's program, and each answer echoes the entry it was asked for.
    const alike = [real.program, real.activation, ABSENT_PROGRAM, ABSENT_ACTIVATION];
    expect([who.name, path, normalized(reached, ...alike)], JSON.stringify(reached)).toEqual([
      who.name,
      path,
      normalized(nothing, ...alike),
    ]);
    // A request the route refuses as malformed would prove nothing.
    expect([who.name, path, nothing.status === 400]).toEqual([who.name, path, false]);
  }
}

function conversationCommand(conversationId: string): string {
  return `${P.conversations}/${encodeURIComponent(conversationId)}/commands`;
}

/** The first bytes a conversations stream sends for a cursors header naming `conversationId`. */
function firstFrame(who: Person, conversationId: string): Promise<string> {
  return who.page.evaluate(
    async ([id, events, probe]) => {
      const abort = new AbortController();
      const stop = setTimeout(() => abort.abort(), 3_000);
      const response = await fetch(events as string, {
        headers: {
          accept: "text/event-stream",
          [probe as string]: "1",
          "x-karst-project-client":
            document.documentElement.getAttribute("data-project-client") ?? "",
          "x-karst-conversation-cursors": `${encodeURIComponent(id as string)}=`,
        },
        signal: abort.signal,
      });
      if (!response.ok) return `HTTP ${String(response.status)}`;
      let text = "";
      try {
        const reader = response.body!.getReader();
        const decoder = new TextDecoder();
        while (!text.includes(id as string)) {
          const { value, done } = await reader.read();
          if (done) break;
          text += decoder.decode(value);
        }
      } catch {
        /* the timer stopped it */
      }
      clearTimeout(stop);
      abort.abort();
      // An author's stream may carry a history frame in the same chunk; only the named frame is compared.
      return text.split("\n\n").find((frame) => frame.includes(id as string)) ?? text;
    },
    [conversationId, `${P.conversations}/events`, PROBE_HEADER] as const,
  );
}

// ---- the journey ----

let admin: Person;
let memberA: Person;
let memberB: Person;
let visitor: Person;
let everyoneElse: readonly Person[];
let head = "";
let memberIds: MemberProgramIds;

it("the admin signs up through the admin link and two members through the open sign-up; the mount is empty", async () => {
  const link = project!.output.find((line) => line.startsWith("admin link: "));
  expect(link).toBeDefined();
  const printed = new URL(link!.slice("admin link: ".length));
  admin = await person("admin", `${origin}${printed.pathname}${printed.search}`);
  await submitPassword(admin, "admin@example.test");
  memberA = await signUp("member A", "a@example.test");
  memberB = await signUp("member B", "b@example.test");
  visitor = await person("visitor", `${origin}/`);
  everyoneElse = [admin, memberB, visitor];
  await embeddedPanel(admin.tab);
  for (const who of [admin, memberA, memberB, visitor]) await showsEmpty(who);
}, 240_000);

it("an author's generate makes the project's program, which a signed-out visitor and a new member see", async () => {
  const started = await pressGenerate(admin, PROJECT_PROMPT);
  expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
  for (const who of [admin, memberA, memberB, visitor])
    await showsBoard(who, PROJECT_LABEL, RUN_MS);
  expect(ids.project).toBe(started.programId);
  assertProvider(provider);
  head = await projectHead(admin);
  expect(head).toMatch(/^mpr1_b3:/u);

  // A fresh document of each resolves the name, and the program's own server code answers them.
  for (const who of [memberB, visitor]) {
    await who.page.reload();
    await showsBoard(who, PROJECT_LABEL);
    await who.page.click("#board-call");
    await who.tab.untilText("#board-reply", "read on the server", WAIT_MS);
  }

  // A signed-out page asks through the same provider: refused, and no run starts.
  const requests = provider.requests.length;
  const refused = await pressGenerate(visitor, VISITOR_PROMPT);
  expect(refused, JSON.stringify(refused)).toMatchObject({
    ok: false,
    code: "KST_SIGN_IN_REQUIRED",
  });
  expect(provider.requests.length).toBe(requests);
  await showsBoard(visitor, PROJECT_LABEL);
  expect(await projectHead(admin)).toBe(head);
}, 360_000);

it("a member's generate on that mount makes their own; everyone else keeps the project's, through a reload", async () => {
  const started = await pressGenerate(memberA, MEMBER_PROMPT);
  expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
  await showsBoard(memberA, MEMBER_LABEL, RUN_MS);
  expect(ids.member).toBe(started.programId);
  expect(ids.member).not.toBe(ids.project);
  assertProvider(provider);

  // Their own survives their own reload, and the run's answer named no other program.
  await memberA.page.reload();
  await showsBoard(memberA, MEMBER_LABEL);

  for (const who of everyoneElse) {
    await showsBoard(who, PROJECT_LABEL);
    await who.page.reload();
    await showsBoard(who, PROJECT_LABEL);
  }
  await showsBoard(memberA, MEMBER_LABEL);
  expect(await projectHead(admin)).toBe(head);
}, 300_000);

it("the member's chat runs over their program and edits it, and its curl never reaches the loopback address", async () => {
  await untilComposer(memberA.tab, CHAT);
  expect((await transcriptOf(memberA.tab, CHAT)).id, "the run's own conversation").toEqual(
    expect.any(String),
  );
  hits = [];

  await sendIn(memberA.tab, CHAT, CHAT_PROMPT);
  await untilChatReply(memberA.tab, CHAT, CHAT_REPLY);
  assertProvider(provider);
  await showsBoard(memberA, MEMBER_EDITED, RUN_MS);

  expect(hits).toEqual([]);
  expect(refusedRow, "the bash row the model read").toBeDefined();
  expect(refusedRow!.exitCode, JSON.stringify(refusedRow)).not.toBe(0);
  expect(refusedRow!.stdout).toBe("");
  expect(refusedRow!.stderr, JSON.stringify(refusedRow)).toMatch(/private|denied|not allowed/iu);

  const transcript = await transcriptOf(memberA.tab, CHAT);
  expect(transcript.helm.at(-1)).toBe(CHAT_REPLY);
  expect(transcript.tools).toEqual(
    expect.arrayContaining(["bash:completed", "source_edit:completed"]),
  );

  for (const who of everyoneElse) await showsBoard(who, PROJECT_LABEL);
  expect(await projectHead(admin)).toBe(head);
}, 300_000);

it("a second member reaches nothing of it by its real ids, nor does an author, whose workspace still shows it", async () => {
  // The ids a real open and a real server call of the member's page carried.
  const opened = memberA.requests.filter((row) => row.url().endsWith(P.open)).at(-1)!;
  const openAnswer = (await (await opened.response())!.json()) as Record<string, any>;
  expect(opened.postDataJSON()).toMatchObject({ programId: ids.member });
  const answers = memberA.requests.length;
  await memberA.page.click("#board-call");
  await memberA.tab.untilText("#board-reply", "read on the server", WAIT_MS);
  const callRequest = memberA.requests.slice(answers).find((row) => row.url().endsWith(P.call));
  expect(callRequest, "the member's page called its program").toBeDefined();
  const callBody = callRequest!.postDataJSON() as Record<string, unknown>;
  const activation = callBody.activationId as string;
  expect(activation).toEqual(expect.any(String));
  expect(JSON.stringify(openAnswer)).toContain(activation);
  const conversation = (await transcriptOf(memberA.tab, CHAT)).id!;
  const memberHead = (await post(memberA, P.generation, { revision: 1, programId: ids.member }))
    .body.head as string;
  expect(memberHead).toMatch(/^mpr1_b3:/u);
  memberIds = {
    program: ids.member,
    activation,
    conversation,
    head: memberHead,
    callBody,
  };

  // The ids are real: the member's own requests are served.
  const own = await post(memberA, P.call, callBody);
  expect(own.status, JSON.stringify(own)).toBe(200);
  const ownSubscribed = await post(memberA, P.subscriptions, {
    subscribe: [{ conversationId: conversation }],
  });
  expect(ownSubscribed.body.subscriptions, JSON.stringify(ownSubscribed)).toContain(conversation);
  // Past the row's check it only asks for a context token, which an unknown conversation never does.
  const ownCommand = await post(memberA, conversationCommand(conversation), {
    id: "own-command",
    command: { type: "source_list", request: {} },
  });
  expect(ownCommand.body.failure.diagnostic.repair.params.reason, JSON.stringify(ownCommand)).toBe(
    "context-stale",
  );

  // A member, on every program and activation route that could read or change it.
  await expectSameAsAbsent(memberB, memberIds, readRoutes);
  await expectSameAsAbsent(memberB, memberIds, writeRoutes);
  // An author reaches the reads no better. The write table is theirs to skip: an author naming an
  // unknown id creates a project program, so there is no absent answer to compare with.
  await expectSameAsAbsent(admin, memberIds, readRoutes);
  await expectSameAsAbsent(visitor, memberIds, readRoutes);
  const opens = await Promise.all(
    [memberB, admin].map((who) => post(who, P.open, { revision: 1, programId: ids.member })),
  );
  for (const answer of opens) {
    expect(answer.status).toBe(409);
    expect(JSON.stringify(answer.body)).toContain("KST_PROGRAM_HEAD_CONFLICT");
  }

  // Their conversation: no create, no command, no subscription, no frame, no row.
  for (const who of [memberB, admin]) {
    const createFor = (programId: string) =>
      post(who, P.conversations, { id: `create-${programId}`, kind: "program", programId });
    if (who === memberB) {
      const created = await createFor(ids.member);
      expect(normalized(created, ids.member)).toBe(
        normalized(await createFor(ABSENT_PROGRAM), ABSENT_PROGRAM),
      );
      // The project's program they can read: what an ID mount's first chat message hears.
      const unwritable = await createFor(ids.project);
      expect(unwritable.status).toBe(403);
      expect(unwritable.body.error, JSON.stringify(unwritable)).toMatchObject({
        code: "KST_ROLE_REQUIRED",
        message: expect.stringContaining("You cannot change this program"),
      });
    } else {
      const created = await createFor(ids.member);
      expect(created.body.ok, JSON.stringify(created)).toBe(false);
      expect(JSON.stringify(created.body)).toContain("KST_PROGRAM_HEAD_CONFLICT");
    }
    const commandFor = (id: string) =>
      post(who, conversationCommand(id), {
        id: "probe-command",
        command: { type: "source_list", request: {} },
      });
    const commanded = await commandFor(conversation);
    expect(commanded.body.failure.diagnostic.repair.params.reason, JSON.stringify(commanded)).toBe(
      "session-not-found",
    );
    expect(normalized(commanded, conversation)).toBe(
      normalized(await commandFor(ABSENT_CONVERSATION), ABSENT_CONVERSATION),
    );
    const subscribeTo = (id: string) =>
      post(who, P.subscriptions, { subscribe: [{ conversationId: id }] });
    expect(normalized(await subscribeTo(conversation), conversation)).toBe(
      normalized(await subscribeTo(ABSENT_CONVERSATION), ABSENT_CONVERSATION),
    );
    const listed = await send(who, "GET", P.conversations);
    expect(listed.status).toBe(200);
    expect(JSON.stringify(listed.body)).not.toContain(conversation);
    const frameOf = async (id: string) => (await firstFrame(who, id)).replaceAll(id, "<id>");
    expect(await frameOf(conversation)).toBe(await frameOf(ABSENT_CONVERSATION));
  }

  // The admin's workspace is the one way an author sees a member's program.
  const workspace = await post(admin, P.programs, { revision: 1 });
  expect(
    (workspace.body.programs as { programId: string; head: string }[]).find(
      ({ programId }) => programId === ids.member,
    ),
  ).toMatchObject({ programId: ids.member, head: memberHead });
  const history = await post(admin, P.history, { revision: 1, programId: ids.member });
  expect(history.body, JSON.stringify(history)).toMatchObject({
    kind: "history",
    programId: ids.member,
    head: memberHead,
    revisions: expect.arrayContaining([
      expect.objectContaining({ paths: [programMain(ids.member)] }),
    ]),
  });
  const source = await post(admin, P.source, { revision: 1, programId: ids.member });
  expect(source.body, JSON.stringify(source)).toMatchObject({
    kind: "source",
    programId: ids.member,
    revisionId: memberHead,
    files: [expect.objectContaining({ path: programMain(ids.member) })],
  });
  expect(JSON.stringify(source.body)).toContain(MEMBER_EDITED);
  // The same routes refuse a member, whose own program is not exempt.
  for (const path of [P.history, P.source]) {
    expect((await post(memberB, path, { revision: 1, programId: ids.member })).status).toBe(403);
  }

  // Nothing above disturbed the program or its running mount.
  await showsBoard(memberA, MEMBER_EDITED);
  const after = await post(memberA, P.call, callBody);
  expect(after.status, JSON.stringify(after)).toBe(200);
  for (const who of everyoneElse) await showsBoard(who, PROJECT_LABEL);
  expect(await projectHead(admin)).toBe(head);
}, 180_000);

it("a second member's and a signed-out page's feed never name the member's program", async () => {
  // Each recorder saw real traffic: the project's program reached them live when it was bound.
  for (const who of [memberB, visitor]) {
    await poll(
      `${who.name}'s feed names the project's program`,
      async () => who.feed.join(""),
      (text) => text.includes(ids.project),
    );
  }
  // And the two who may hear of it did.
  for (const who of [memberA, admin]) {
    await poll(
      `${who.name}'s feed names the member's program`,
      async () => who.feed.join(""),
      (text) => text.includes(ids.member),
    );
  }
  for (const who of [memberB, visitor]) {
    const text = who.feed.join("");
    expect([who.name, text.includes(ids.member)]).toEqual([who.name, false]);
    expect([who.name, text.includes(memberIds.conversation)]).toEqual([who.name, false]);
    expect([who.name, text.includes(MEMBER_LABEL)]).toEqual([who.name, false]);
    expect([who.name, [...who.labels]]).toEqual([who.name, [PROJECT_LABEL]]);
  }
  // An author's page hears the binding and still re-resolved to the project's own every time.
  expect([...admin.labels]).toEqual([PROJECT_LABEL]);
}, 120_000);

it("a signed-out page's chat stops asking for its stream, and a sign-in in another tab brings it back with no reload", async () => {
  const late = await person("late", `${origin}/`);
  await showsBoard(late, PROJECT_LABEL);
  // The chat's stream and the feed are virtual streams; the test's own probes are not.
  const streams = () => virtualStreams(late.page, `${P.conversations}/events`);
  await poll(
    "the chat's first ask",
    async () => (await streams()).length,
    (asked) => asked >= 1,
  );
  // Backoff from 500 ms would have asked three more times by then.
  await late.page.waitForTimeout(4_000);
  expect(await streams()).toHaveLength(1);
  const feeds = () => virtualStreams(late.page, "/__karst/project/events");
  const feedsSignedOut = (await feeds()).length;

  await late.page.evaluate(() => {
    (globalThis as { sameDocument?: boolean }).sameDocument = true;
  });
  const elsewhere = await late.context.newPage();
  await elsewhere.goto(`${origin}/__karst/sign-in`);
  const signedIn = await elsewhere.evaluate(async (email) => {
    const answer = await fetch("/__karst/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: `a long password for ${email}` }),
    });
    return answer.status;
  }, "b@example.test");
  expect(signedIn).toBe(200);
  await elsewhere.close();

  await late.page.bringToFront();
  await late.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await poll(
    "the chat's ask after the sign-in",
    async () => (await streams()).length,
    (asked) => asked >= 2,
  );
  const answered = await poll(
    "the chat's answer after the sign-in",
    async () => (await streams()).at(-1)!.status,
    (status) => status !== undefined,
  );
  expect(answered).toBe(200);
  expect(await streams()).toHaveLength(2);
  // The gateway reads a feed's viewer at its open, so the page's feed opens again as this user.
  await poll(
    "the feed's open after the sign-in",
    async () => (await feeds()).length,
    (opened) => opened > feedsSignedOut,
  );
  expect(
    await late.page.evaluate(() => (globalThis as { sameDocument?: boolean }).sameDocument),
  ).toBe(true);
}, 120_000);

it("the member's reset brings the project's program back without a reload, and its head never moved", async () => {
  await memberA.page.evaluate(() => {
    document.getElementById("answer")!.textContent = "";
    (globalThis as unknown as { __notReloaded?: boolean }).__notReloaded = true;
  });
  await memberA.page.click("#reset");
  const reset = await answerOf(memberA);
  expect(reset, JSON.stringify(reset)).toMatchObject({ ok: true, programId: ids.member });
  await showsBoard(memberA, PROJECT_LABEL);
  expect(
    await memberA.page.evaluate(
      () => (globalThis as unknown as { __notReloaded?: boolean }).__notReloaded,
    ),
  ).toBe(true);

  // The chat left their program, and did not join the project's.
  await poll(
    "the member's chat left their program",
    async () => (await transcriptOf(memberA.tab, CHAT)).id,
    (id) => id !== memberIds.conversation,
  );
  expect((await transcriptOf(memberA.tab, CHAT)).id).toBe("");

  await memberA.page.reload();
  await showsBoard(memberA, PROJECT_LABEL);
  for (const who of everyoneElse) await showsBoard(who, PROJECT_LABEL);
  expect(await projectHead(admin)).toBe(head);
}, 120_000);

it("the same curl reaches the loopback address from an author's chat", async () => {
  hits = [];
  await embeddedPanel(admin.tab);
  await sendPrompt(admin.tab, AUTHOR_CURL_PROMPT);
  await untilReply(admin.tab, AUTHOR_CURL_REPLY);
  assertProvider(provider);
  expect(hits).toEqual(["/from-author"]);

  // Nothing here restarted the service, wrote an error line, or threw in a page.
  expect(project!.startBlocks()).toBe(1);
  expect(project!.errors).toEqual([]);
  for (const who of [admin, memberA, memberB, visitor])
    expect([who.name, who.tab.errors]).toEqual([who.name, []]);
}, 300_000);
