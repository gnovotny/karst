// The generation status read a run follow settles on: which answers are a
// run, which end the follow, and which read as a failed read.
import { describe, expect, test } from "vitest";

import { HELM_CLIENT_HEADER } from "../src/binding";
import { generationRun, generationRunStatus } from "../src/run-status";

const RUNNING = {
  runId: "mgr1_run",
  origin: "application",
  status: "running",
  submissions: 1,
  expectedHead: null,
  startedAt: "2026-10-23T00:00:00.000Z",
  settledAt: null,
  settledRevisionId: null,
  diagnostics: [],
};
const answer = (run: unknown, extra: Record<string, unknown> = {}) => ({
  revision: 1,
  kind: "generation",
  programId: "dash",
  head: null,
  persistence: "ephemeral",
  settledHead: null,
  savedHead: null,
  reservation: null,
  run,
  asking: false,
  ...extra,
});
const ENDED = {
  generationUnavailable: {
    code: "KST_PROGRAM_ENDED",
    fault: "user",
    message: "KST_PROGRAM_ENDED: discarded",
    repair: { id: "generate-fresh-program", params: { reason: "discarded", programId: "dash" } },
  },
};

describe("generationRun", () => {
  test("reads the run id and status; no run record and an ended program read null", () => {
    expect(generationRun("dash", answer(RUNNING))).toEqual({
      runId: "mgr1_run",
      status: "running",
    });
    expect(generationRun("dash", answer({ ...RUNNING, status: "cancelled" }))).toEqual({
      runId: "mgr1_run",
      status: "cancelled",
    });
    expect(generationRun("dash", answer(null))).toBeNull();
    expect(generationRun("dash", answer(RUNNING, ENDED))).toBeNull();
  });

  test("an answer for another program, revision or shape reads undefined", () => {
    for (const value of [
      null,
      [],
      answer(RUNNING, { programId: "other" }),
      answer(RUNNING, { revision: 2 }),
      answer(RUNNING, { kind: "status" }),
      answer({ ...RUNNING, status: "paused" }),
      answer({ ...RUNNING, runId: "" }),
      answer(RUNNING, { generationUnavailable: { fault: "user" } }),
    ]) {
      expect(generationRun("dash", value), JSON.stringify(value)).toBeUndefined();
    }
  });
});

describe("generationRunStatus", () => {
  test("posts the program with the client identity and reads only a 200 answer", async () => {
    const requests: { url: string; init: RequestInit }[] = [];
    let reply: () => Response = () =>
      new Response(JSON.stringify(answer(RUNNING)), { status: 200 });
    const read = generationRunStatus({
      clientId: () => "pbc1_client",
      fetch: async (url, init) => {
        requests.push({ url, init });
        return reply();
      },
    });
    await expect(read("dash")).resolves.toEqual({ runId: "mgr1_run", status: "running" });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("/__karst/program/generation");
    expect(requests[0]!.init).toMatchObject({
      method: "POST",
      body: JSON.stringify({ revision: 1, programId: "dash" }),
    });
    expect(new Headers(requests[0]!.init.headers).get(HELM_CLIENT_HEADER)).toBe("pbc1_client");
    reply = () => new Response(JSON.stringify(answer(RUNNING)), { status: 500 });
    await expect(read("dash")).resolves.toBeUndefined();
    reply = () => new Response("not json", { status: 200 });
    await expect(read("dash")).resolves.toBeUndefined();
    reply = () => {
      throw new TypeError("offline");
    };
    await expect(read("dash")).resolves.toBeUndefined();
  });

  test("without a project client identity it reads undefined and sends nothing", async () => {
    let sent = 0;
    const read = generationRunStatus({
      clientId: () => null,
      fetch: async () => {
        sent += 1;
        return new Response("{}");
      },
    });
    await expect(read("dash")).resolves.toBeUndefined();
    expect(sent).toBe(0);
  });
});
