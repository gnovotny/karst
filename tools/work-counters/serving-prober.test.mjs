/**
 * The serving prober against a local server standing in for the gateway: open-loop sends that do
 * not wait for a blocked answer, release headers, the activation an open hands the later probes
 * (and the release of every other one), and the per-phase summary.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import test, { after, before } from "node:test";

import { percentiles, probeSummary, startServingProber } from "./serving-prober.mjs";

let server;
let origin;
const seen = [];
/** While set, `/slow` answers only once it resolves. */
let gate;

before(async () => {
  server = createServer((request, response) => void answer(request, response));
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((done) => server.close(done)));

async function answer(request, response) {
  let body = "";
  for await (const chunk of request) body += chunk;
  seen.push({
    path: request.url,
    revision: request.headers["x-karst-project-revision"],
    body,
    atMs: performance.timeOrigin + performance.now(),
  });
  if (request.url === "/open") {
    const opened = seen.filter((row) => row.path === "/open").length;
    response.end(JSON.stringify({ activationId: `a${opened}` }));
    return;
  }
  if (request.url === "/slow") await gate;
  response.end("ok");
}

void test("sends on schedule while an answer is blocked, with the newest release headers and the open's activation", async () => {
  let release;
  gate = new Promise((done) => (release = done));
  const prober = startServingProber(origin);
  prober.headers({ "x-karst-project-revision": "r1" });
  prober.start([
    {
      name: "serving",
      everyMs: 10,
      probes: [
        { kind: "slow", method: "GET", path: "/slow", headers: {} },
        { kind: "fast", method: "GET", path: "/fast", headers: {}, release: true },
      ],
    },
    {
      name: "a12",
      everyMs: 20,
      probes: [
        { kind: "open", method: "POST", path: "/open", headers: {}, body: "{}", opens: true },
        {
          kind: "call",
          method: "POST",
          path: "/call",
          headers: {},
          body: '{"activationId":"{activationId}"}',
          activation: true,
        },
      ],
    },
  ]);
  await new Promise((done) => setTimeout(done, 150));
  prober.headers({ "x-karst-project-revision": "r2" });
  await new Promise((done) => setTimeout(done, 150));
  release();
  const { results, unanswered } = await prober.stop();
  assert.equal(unanswered, 0);
  const slow = results.filter((row) => row.kind === "slow");
  const fast = results.filter((row) => row.kind === "fast");
  // Open loop: the blocked `/slow` answers did not hold back the sends after them.
  assert.ok(slow.length >= 10 && fast.length >= 10, `${slow.length} slow, ${fast.length} fast`);
  assert.ok(Math.max(...slow.map((row) => row.doneMs)) > 100);
  assert.ok(fast.every((row) => row.status === 200));
  const revisions = seen.filter((row) => row.path === "/fast").map((row) => row.revision);
  assert.equal(revisions[0], "r1");
  assert.equal(revisions.at(-1), "r2");
  // The first open's activation names every call; each later open's is released.
  const calls = seen.filter((row) => row.path === "/call");
  assert.ok(calls.length > 0 && calls.every((row) => row.body === '{"activationId":"a1"}'));
  const opens = seen.filter((row) => row.path === "/open").length;
  await new Promise((done) => setTimeout(done, 50));
  const released = seen.filter((row) => row.path === "/__karst/program/release");
  assert.equal(released.length, opens - 1);
  assert.deepEqual(JSON.parse(released[0].body), { revision: 1, activationIds: ["a2"] });
});

void test("summarizes waits and event-loop delay per phase, leaving out what falls in neither", () => {
  const results = [
    { set: "serving", kind: "document", sentAtMs: 5, doneMs: 2, status: 200 },
    { set: "serving", kind: "document", sentAtMs: 15, doneMs: 40, status: 200 },
    { set: "serving", kind: "document", sentAtMs: 16, doneMs: 60, status: 409 },
    { set: "serving", kind: "document", sentAtMs: 30, doneMs: 999, status: 200 },
  ];
  const summary = probeSummary([[0, 10]], [[12, 20]], results, {
    thread0: "4 0.5\n14 30\n18 1\n25 500\n",
  });
  assert.deepEqual(summary.waits["serving document"], {
    edit: { n: 2, p50: 40, p95: 60, max: 60 },
    idle: { n: 1, p50: 2, p95: 2, max: 2 },
    failed: { edit: 1, idle: 0 },
  });
  assert.deepEqual(summary.eventLoop.thread0, {
    edit: { n: 2, p50: 1, p95: 30, max: 30 },
    idle: { n: 1, p50: 0.5, p95: 0.5, max: 0.5 },
  });
  assert.deepEqual(percentiles([]), { n: 0 });
});
