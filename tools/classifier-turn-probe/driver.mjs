/**
 * Classifier turn probe: serving's main-thread cost of Helm classifier turns.
 *
 * This process runs a scripted System One server and forks `service.mjs`, a ui-demo project
 * served from this checkout. It sends classifier turns over the project gateway's conversation
 * routes, as a page sends them, and brackets each turn with `begin`/`end` messages to the service,
 * which reports that window's main-thread CPU, event-loop delay and, with `profile`, a CPU profile.
 *
 * Usage, from the repository root (see README.md):
 *   node --import tsx tools/classifier-turn-probe/driver.mjs <kind> <turns> [profile]
 *   kind: element | construction | collection
 */
import { fork } from "node:child_process";
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");
const [kind = "element", turnsArg = "4", profileArg] = process.argv.slice(2);
const TURNS = Number(turnsArg);
const PROFILE = profileArg === "profile";
const RUN = `${kind}-${PROFILE ? "prof" : "time"}-${Date.now()}`;
const OUT = join(REPO, ".karst/performance-work/classifier-turn-probe", RUN);
mkdirSync(OUT, { recursive: true });
const QLOG = join(OUT, "questions.jsonl");

const { gatewayPort, openConversationTab } =
  await import("../../packages/project-service/test/helpers/conversation-tab.ts");

const instr = (pattern) => (_id, q) => pattern.test(q.instructions);
const idIs = (pattern) => (id) => pattern.test(id);
const criterion = (pattern) => (q) =>
  Object.entries(q.criteria ?? {}).find(([, text]) => pattern.test(text ?? ""))?.[0];

// ---- the scenarios: request text per turn, and the scripted answers ----
let currentTurn = -1;
const KIND_Q = instr(/^What is the latest message doing\?$/u);
/** Each rule is `[match(id, question), answer]`; an answer is a choice key, a boolean or a function of the question. */
const SCENARIOS = {
  element: {
    // Alternates so every turn edits the button the last one left.
    messages: (turn) =>
      turn % 2 === 0
        ? 'make the Copy Link button say "Copy"'
        : 'make the Copy button say "Copy Link"',
    rules: [
      [KIND_Q, "edit"],
      [idIs(/^scope:route:\/cards$/u), true],
      [
        idIs(/^edit-target/u),
        (q) =>
          criterion(
            currentTurn % 2 === 0
              ? /<Button[^>]*>\s*Copy Link\s*<\/Button>/u
              : /<Button[^>]*>\s*Copy\s*<\/Button>/u,
          )(q),
      ],
      [idIs(/^edit-page$/u), (q) => criterion(/^The page \/cards,/u)(q)],
      [idIs(/^edit-cap-label$/u), true],
      [
        idIs(/^edit-label-text$/u),
        (q) => criterion(currentTurn % 2 === 0 ? /^"Copy"$/u : /^"Copy Link"$/u)(q),
      ],
    ],
  },
  construction: {
    messages: (turn) => `Add a badge that says "Beta ${turn}" at the top of the cards page`,
    rules: [
      [KIND_Q, "new"],
      [instr(/^Does the latest request ask for this building block: BadgeElement\b/u), true],
      [idIs(/^target$/u), (q) => criterion(/^component Cards in src\/cards\/index\.tsx/u)(q)],
      [idIs(/^scope:route:\/cards$/u), true],
      [instr(/page/u), (q) => criterion(/\/cards/u)(q)],
    ],
  },
  collection: {
    messages: () => "Add a notes collection with a title.",
    rules: [
      [KIND_Q, "new"],
      [instr(/^Does the latest request ask for this building block: CRUD \(/u), true],
      [
        instr(/which phrase of the request names the kind of record the collection stores/u),
        (q) => criterion(/^"notes"$/u)(q),
      ],
      [instr(/does it ask for a field called "title"/u), true],
      [instr(/with a field "title" \(title\): which kind/u), "text"],
    ],
  },
};
const scenario = SCENARIOS[kind];
if (scenario === undefined) throw new Error(`unknown kind ${kind}`);

function answer(id, q) {
  const rule = scenario.rules.find(([match]) => match(id, q));
  let picked = rule === undefined ? undefined : rule[1];
  if (typeof picked === "function") picked = picked(q);
  if (q.type !== "choice") return { type: q.type, [q.type]: picked === true ? 1 : 0 };
  const keys = Object.keys(q.criteria ?? {});
  const choice =
    typeof picked === "string" && keys.includes(picked)
      ? picked
      : (["new", "nothing", "none", "end"].find((key) => keys.includes(key)) ?? keys[0]);
  return {
    type: "choice",
    choice,
    confidence: 1,
    probabilities: Object.fromEntries(keys.map((key) => [key, key === choice ? 1 : 0])),
  };
}

// ---- the scripted System One server ----
const server = createServer((request, response) => {
  let body = "";
  request.setEncoding("utf8");
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    const parsed = JSON.parse(body);
    const answers = Object.fromEntries(
      Object.entries(parsed.questions).map(([id, q]) => [id, answer(id, q)]),
    );
    appendFileSync(
      QLOG,
      `${JSON.stringify({
        turn: currentTurn,
        bytes: body.length,
        latest: parsed.state?.latest_message,
        questions: Object.fromEntries(
          Object.entries(parsed.questions).map(([id, q]) => [
            id,
            {
              type: q.type,
              instructions: q.instructions,
              criteria: q.criteria,
              answer: answers[id],
            },
          ]),
        ),
      })}\n`,
    );
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        model: "jev-1.13.0",
        answers,
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );
  });
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const scriptedUrl = `http://127.0.0.1:${server.address().port}`;

// ---- the service child ----
const require = createRequire(join(REPO, "packages/cli/package.json"));
const child = fork(join(HERE, "service.mjs"), [], {
  execArgv: [
    "--import",
    "data:text/javascript,globalThis.__DEV__=true;globalThis.__OBSERVE__=true;globalThis.__TEST__=true",
    "--import",
    require.resolve("tsx"),
  ],
  env: {
    ...process.env,
    NODE_PATH: join(REPO, "node_modules/.pnpm/node_modules"),
    PROBE_SCRIPTED_URL: scriptedUrl,
    PROBE_PROFILE: PROFILE ? "1" : "0",
    PROBE_OUT: OUT,
    TSX_TSCONFIG_PATH: join(REPO, "packages/solid-kernel/tsconfig.json"),
  },
  cwd: REPO,
  stdio: ["ignore", "inherit", "inherit", "ipc"],
});
const inbox = [];
const waiters = [];
child.on("message", (message) => {
  const waiter = waiters.shift();
  if (waiter !== undefined) waiter(message);
  else inbox.push(message);
});
child.on("exit", (code) => {
  console.error(`service exited ${code}`);
  for (const waiter of waiters.splice(0)) waiter({ kind: "exited", code });
  inbox.push({ kind: "exited", code });
});
const next = (timeoutMs = 600_000) =>
  inbox.length > 0
    ? Promise.resolve(inbox.shift())
    : new Promise((done, fail) => {
        const timer = setTimeout(() => fail(new Error("service message timeout")), timeoutMs);
        waiters.push((message) => {
          clearTimeout(timer);
          done(message);
        });
      });

const deadline = (ms) => Date.now() + ms;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function poll(what, check, ms = 120_000) {
  const until = deadline(ms);
  while (!check()) {
    if (Date.now() > until) throw new Error(`timeout: ${what}`);
    await sleep(20);
  }
}

const results = [];
let projectParent;
try {
  const ready = await next(600_000);
  projectParent = ready.parent;
  if (ready.kind !== "ready") throw new Error(JSON.stringify(ready));
  const base = ready.browserUrl;
  console.error(`service ready at ${base} (${ready.root})`);
  // The page bootstrap's browser client id.
  let clientId;
  for (const until = deadline(180_000); clientId === undefined;) {
    try {
      const html = await (await fetch(base)).text();
      const payload = /data-project-bootstrap>([^<]+)<\/script>/u.exec(html)?.[1];
      if (payload !== undefined) clientId = JSON.parse(payload).browserClientId;
    } catch {
      // Not serving yet.
    }
    if (clientId === undefined) {
      if (Date.now() > until) throw new Error("no bootstrap");
      await sleep(250);
    }
  }
  const port = gatewayPort(base);
  const tab = await openConversationTab(port, clientId);
  const records = (id) =>
    tab
      .state(id)
      .messages.filter(
        (message) => message.role === "custom" && message.customType === "karst-classifier",
      )
      .map((message) => message.details);
  // Let the opening settle (initial publish, Helm launch) before the first window.
  await sleep(5_000);
  // An idle window: the probe's own cost and any background work.
  child.send({ kind: "begin", label: "idle" });
  const idleBegun = await next();
  await sleep(3_000);
  child.send({ kind: "end" });
  const idle = await next();
  results.push({ ...idle, loadAtBegin: idleBegun.load1 });
  console.error(JSON.stringify(idle));

  for (let turn = 0; turn < TURNS; turn += 1) {
    currentTurn = turn;
    const created = await port.create(tab.clientId, {
      id: `create-${turn}`,
      kind: "helm",
      route: "classifier-only",
    });
    if (!created.ok) throw new Error(JSON.stringify(created.error));
    const id = created.conversationId;
    await poll("conversation snapshot", () => tab.has(id), 60_000);
    await sleep(1_000);
    child.send({ kind: "begin", label: `turn-${turn}` });
    const begun = await next();
    const sent = await port.command(tab.clientId, id, {
      id: `send-${turn}`,
      command: { type: "send", message: scenario.messages(turn) },
    });
    if (!sent.ok) throw new Error(JSON.stringify(sent));
    await poll(
      "turn end",
      () => tab.state(id).classifierTurn === null && records(id).length >= 1,
      300_000,
    );
    child.send({ kind: "end" });
    const ended = await next();
    const record = records(id).at(-1);
    const row = {
      ...ended,
      loadAtBegin: begun.load1,
      message: scenario.messages(turn),
      next: record.outcome.next,
      summary: record.outcome.summary,
      diagnostic: record.outcome.diagnostic?.code,
      pending: record.pending?.question,
      ...(process.env.PROBE_TRACE === "1" ? { trace: record.trace } : {}),
    };
    results.push(row);
    console.error(JSON.stringify(row));
    // Delivery of an accepted write settles before the next window.
    await sleep(4_000);
  }
  tab.close();
} finally {
  writeFileSync(join(OUT, "results.json"), JSON.stringify(results, null, 2));
  child.send({ kind: "close" });
  await Promise.race([next(60_000).catch(() => undefined), sleep(60_000)]);
  if (child.exitCode === null) child.kill("SIGKILL");
  server.close();
  if (projectParent !== undefined) rmSync(projectParent, { recursive: true, force: true });
  console.error(`out: ${OUT}`);
  process.exit(0);
}
