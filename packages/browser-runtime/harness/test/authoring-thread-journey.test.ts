// `worker` boundary mode on the browser runtime, its default: the starts name no mode, so a spawned
// authoring thread shows the service process ran `worker` unasked. Serving on the service
// process's main thread, authoring in a guest thread it starts through `node:worker_threads`. The
// `ui-demo` starter on SQLite, one harness, two service process runs. What lower layers cannot
// show, all in the browser:
// - the thread runs the release's `authoring-worker.js`; accepted history (sqlite-wasm and its
//   OPFS SAH pool) opens in it, and its realm, not the main thread's, holds the history writer lock
//   and the mutation lease;
// - an edit is gated in the thread and delivered to the frame; its server function, served by the
//   host child the thread launched, reads the SQLite store serving owns over `/_server`;
// - a Helm GET answers; `POST /__karst/project/restart` restarts the service in the process with a
//   new thread; a control export's tree carries the accepted file;
// - `stop()` leaves no `karst/` Web Lock.
// When the thread dies (`process.exit(70)` evaluated in it over Chrome's debugger):
// - at idle: the frame keeps its release under KST_AUTHORING_STOPPED `restarting`, `karst start` restarts the
//   service in the process, the host children the thread launched end with it, and the SQLite
//   store serving owns stays open (its lock held by the same Worker, `sqlite.sock` listened once);
// - again within 60 s: KST_AUTHORING_STOPPED_NOT_RESTARTED `crash-loop` with `restart-service`; the service process runs on,
//   and a stop and start of the runtime (the steps `lifecycle.restart` runs) recovers and reopens
//   the accepted head;
// - while it prepares an edit (before its commit): after the restart the head is the head before
//   that edit, and the edit's retry under its invocation id commits once.
// The deaths follow in the same run (the requested restart is no death, so the crash-loop guard
// counts none before them); the second run starts after the crash loop. A reopen after a clean
// stop is `karstbox-journey`'s p-limit case.
// On the karstbox page (its own harness, the harness starter), in a crash loop: one click on
// Helm's Restart (its conversation catalogue, on serving, answers under the hold) makes the page
// restart the runtime, which clears the hold and starts a new authoring thread.
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Frame, Page, Worker } from "playwright";

import { ensureImage } from "../../src/image.js";
import { ensureStarterBundle } from "../../src/starter-bundles.js";
import { openHarness, type Harness } from "../src/harness.js";
import {
  AUTHORING_THREAD_SELECTOR,
  injectWorkerFault,
  preparationExitExpression,
  threadExitExpression,
} from "../src/worker-fault.js";
import { bundleAgentDriver } from "../scripts/agent-driver-bundle.mjs";
import { expected113 } from "./expected-headers.js";
import { runtimeProcessWorker, runtimeWorker } from "./journey-runtimes.js";

const STARTER = "ui-demo";
const AUTHORING_ENTRY = "/karst/dist/authoring-worker.js";
const MAIL_PAGE = "src/mail/index.tsx";
const HEADING = '<h1 class="text-xl font-bold">Inbox</h1>';
const EDITED = "Inbox C3";
const DEBUGGING_PORT = 9343;
const KARSTBOX_DEBUGGING_PORT = 9344;

/** A collection, and a server function that creates a row of it and then finds every row. */
const SERVER_SOURCES = [
  {
    path: "src/schema.ts",
    source: `import { collection } from "karst/db";
export const Note = collection("note", { title: { type: "text", required: true } });
`,
  },
  {
    path: "src/notes.ts",
    source: `"use server";
"use interpreter";
import { create, find } from "karst/db";
export async function addNote(title: string): Promise<{ created: string; titles: (string | null)[] }> {
  const created = await create({ collection: "note", data: { title }, select: { id: true } });
  const rows = await find({ collection: "note", select: { title: true }, sort: [{ title: "asc" }], limit: null });
  return { created: typeof created.id, titles: rows.map((row) => row.title) };
}
`,
  },
] as const;

/** The mail page with the edited heading and a button that calls `addNote`. */
function editedMailPage(source: string, heading = EDITED): string {
  expect(source).toContain(HEADING);
  return `import { createSignal as noteSignal } from "solid-js"
import { addNote } from "../notes"
${source.replace(
  HEADING,
  `<h1 class="text-xl font-bold">${heading}</h1>
            <NoteProbe />`,
)}
function NoteProbe() {
  const [result, setResult] = noteSignal("idle")
  return <>
    <button id="run-note" onClick={async () => {
      try { setResult(JSON.stringify(await addNote("note-row"))) }
      catch (error) { setResult(\`error: \${error instanceof Error ? error.message : String(error)}\`) }
    }}>Run</button>
    <p id="result-note">{result()}</p>
  </>
}
`;
}

interface BrokerEvent {
  readonly type: string;
  readonly pid: number;
  readonly ppid?: number;
  readonly entry?: string;
  readonly argv?: readonly string[];
  /** A thread's id; on `process-launch`, the launching thread's. */
  readonly workerId?: number;
  readonly code?: number;
  /** A `channel-listen`'s address. */
  readonly address?: string;
}

let harness: Harness;
let imageVersion: string;
let driver: string;

const edit = <T>(input: unknown) => harness.run<T>("phase-c-c4-edit.js", input);
const preview = () => harness.page.frameLocator("#sandbox").frameLocator("#karst-c4-preview");
const events = async () => (await edit<{ events: BrokerEvent[] }>({ action: "events" })).events;
const heldLocks = async () => (await edit<{ locks: string[] }>({ action: "locks" })).locks;
const authoringSpawns = (rows: readonly BrokerEvent[]) =>
  rows.filter((row) => row.type === "worker-spawn" && row.entry?.endsWith(AUTHORING_ENTRY));

/** One request to the gateway, as Helm's shell sends it. */
const gateway = (path: string, method: string, headers: Record<string, string>, body?: string) =>
  edit<{ status: number; body: string }>({
    action: "request",
    previewOrigin: harness.origins.preview,
    path,
    method,
    headers,
    ...(body === undefined ? {} : { body }),
  });

/** The gateway shell's own client id, which Helm's routes answer. */
async function clientId(): Promise<string> {
  const shell = await gateway("/", "GET", { accept: "text/html" });
  const client = /"browserClientId"\s*:\s*"([^"]+)"/u.exec(shell.body)?.[1];
  expect(client, shell.body.slice(0, 512)).toBeDefined();
  return client!;
}

async function helmAnswers(): Promise<void> {
  const client = await clientId();
  await expect
    .poll(
      async () =>
        (await gateway("/__karst/settings", "GET", { "x-karst-project-client": client })).status,
      { timeout: 120_000, interval: 100 },
    )
    .toBe(200);
}

/**
 * The `karst/` Web Locks this Worker's realm holds: the holder of a probe lock it takes names its
 * own client among the origin's holders.
 */
const realmLocks = (worker: Worker) =>
  worker.evaluate(async () => {
    const locks = (globalThis as unknown as { navigator: { locks: LockManager } }).navigator.locks;
    const probe = `c3-realm-probe/${String(Math.random())}`;
    return await locks.request(probe, async () => {
      const { held = [] } = await locks.query();
      const own = held.find((lock) => lock.name === probe)?.clientId;
      return held
        .filter((lock) => lock.clientId === own && lock.name?.startsWith("karst/") === true)
        .map((lock) => lock.name!)
        .sort();
    });
  });

async function run(body: (pid: number) => Promise<void>): Promise<void> {
  let started = false;
  try {
    const boot = await edit<{ processId: number }>({
      action: "start",
      starter: STARTER,
      imageVersion,
      previewOrigin: harness.origins.preview,
      driver,
    });
    started = true;
    await body(boot.processId);
  } catch (error) {
    const serviceLines = started
      ? await edit<{ lines: { line: string }[] }>({ action: "lines" }).then(
          (row) => row.lines.map((entry) => entry.line).slice(-80),
          (failure: unknown) => String(failure),
        )
      : null;
    console.error(
      "AUTHORING_THREAD_JOURNEY_FAILURE",
      JSON.stringify({
        error: error instanceof Error ? error.stack : String(error),
        serviceLines,
        events: started ? await events().catch(String) : null,
        log: harness.log.slice(-40),
      }),
    );
    throw error;
  } finally {
    if (started) {
      expect(await edit({ action: "stop" })).toEqual({ stopped: true });
      // A resolved stop leaves no `karst/` Web Lock held: none leaked. This does not show the
      // thread closed its lease and history itself, since the browser frees a terminated
      // Worker's locks too.
      expect(await heldLocks()).toEqual([]);
    }
  }
}

/** Waits until the service printed every line of `wanted`, gathering what it printed in `seen`. */
async function untilLines(seen: string[], ...wanted: string[]): Promise<void> {
  await expect
    .poll(
      async () => {
        const { lines } = await edit<{ lines: { line: string }[] }>({ action: "lines" });
        seen.push(...lines.map((entry) => entry.line));
        return wanted.every((line) => seen.includes(line));
      },
      { timeout: 180_000, interval: 100 },
    )
    .toBe(true);
}

/** Evaluates `expression` in the authoring thread, which reports to `binding` before it exits. */
const faultThread = (binding: string, expression: string) =>
  injectWorkerFault({
    port: DEBUGGING_PORT,
    urlIncludes: "host/browser-node/node.js",
    select: AUTHORING_THREAD_SELECTOR,
    binding,
    expression,
  });

/** The processes the thread `workerId` of `pid` launched, and those of them still running. */
function launchedBy(rows: readonly BrokerEvent[], pid: number, workerId: number) {
  const launched = rows
    .filter((row) => row.type === "process-launch" && row.ppid === pid && row.workerId === workerId)
    .map((row) => row.pid);
  const exited = new Set(rows.filter((row) => row.type === "process-exit").map((row) => row.pid));
  return { launched, running: launched.filter((child) => !exited.has(child)) };
}

/** The SQLite store's Web Lock and the client (its Worker) that holds it. */
const storeLocks = async () =>
  (
    await edit<{ holders: { name: string; clientId: string }[] }>({ action: "locks" })
  ).holders.filter((lock) => lock.name.startsWith("karst/sqlite/"));

/**
 * Reports each boot-hold notice a frame document shows to the `c5Hold` binding, with the
 * document's headings at that moment. Runs in every document of the page (an init script) and in
 * the frame's current one.
 */
function watchHolds(): void {
  const view = globalThis as unknown as {
    c5Hold?: (payload: string) => Promise<void>;
    c5Watch?: true;
  };
  if (view.c5Watch === true) return;
  view.c5Watch = true;
  let last = "";
  const report = () => {
    const text = document.querySelector("output[data-project-boot-hold]")?.textContent ?? "";
    if (text === last) return;
    last = text;
    if (text === "") return;
    const headings = [...document.querySelectorAll("h1")].map((node) => node.textContent ?? "");
    void view.c5Hold?.(JSON.stringify({ text, headings }));
  };
  new MutationObserver(report).observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
  });
  report();
}

/** Clicks the page's `addNote` probe and answers its next result. */
async function addNote(): Promise<{ created?: string; titles?: string[] } | string> {
  const result = preview().locator("#result-note");
  const before = (await result.textContent()) ?? "";
  await preview()
    .locator("#run-note")
    .evaluate((button) => (button as HTMLButtonElement).click());
  await expect
    .poll(async () => (await result.textContent()) ?? "", { timeout: 120_000 })
    .not.toBe(before);
  const text = (await result.textContent())!;
  return text.startsWith("error:") ? text : JSON.parse(text);
}

describe("authoring in a guest thread", () => {
  beforeAll(async () => {
    const image = await ensureImage();
    imageVersion = image.boot.version;
    const bundle = await ensureStarterBundle(image, STARTER);
    driver = await bundleAgentDriver();
    harness = await openHarness({
      expected: expected113,
      image: true,
      starterBundles: new Map([[STARTER, bundle.dir]]),
      args: [`--remote-debugging-port=${DEBUGGING_PORT}`],
    });
  }, 600_000);

  afterAll(async () => {
    await harness?.close();
  }, 120_000);

  it("opens history in the thread, gates and delivers an edit, serves, restarts and exports; holds a thread death and restarts in the process, ending the thread's children; a crash loop holds until the page restarts; a death while preparing an edit commits it once on retry", async () => {
    const holds: { text: string; headings: string[] }[] = [];
    await harness.page.exposeBinding("c5Hold", (_source, payload: string) => {
      holds.push(JSON.parse(payload) as { text: string; headings: string[] });
    });
    await harness.page.addInitScript(watchHolds);
    const holdOf = (reason: string) =>
      holds.find((hold) => hold.text.includes(`{"reason":"${reason}"}`));
    const starterPage = await readFile(
      new URL(`../../../catalog/starters/${STARTER}/${MAIL_PAGE}`, import.meta.url),
      "utf8",
    );
    const RETRIED = "Inbox C5 retried";
    const MARKER = "c5-preparation-death";
    let restartMs = 0;

    await run(async (pid) => {
      await preview().getByText("Inbox", { exact: true }).first().waitFor({ timeout: 180_000 });
      // Under the default mode the service process started one authoring thread, from the
      // release's entry.
      const spawned = authoringSpawns(await events());
      expect(spawned, JSON.stringify(await events())).toHaveLength(1);
      expect(spawned[0]!.pid).toBe(pid);

      // History opened in the thread: its realm holds the history writer lock and the mutation
      // lease; the main thread holds neither.
      const isHistory = (name: string) => name.startsWith("karst/accepted-history/");
      const thread = await realmLocks(
        await runtimeWorker(harness.page.workers(), AUTHORING_ENTRY, false),
      );
      expect(thread.filter(isHistory), JSON.stringify(thread)).toHaveLength(1);
      expect(thread).toContain("karst/mutation-lease//workspace");
      const main = await realmLocks(await runtimeProcessWorker(harness.page.workers(), "service"));
      expect(
        main.filter((name) => isHistory(name) || name.startsWith("karst/mutation-lease/")),
      ).toEqual([]);

      // An edit gated in the thread and delivered to the frame.
      // The starter is history-sourced: its accepted page is the checkout's starter file.
      const mailPage = editedMailPage(starterPage);
      const written = await edit<{ outcome: string }>({
        action: "write",
        files: [...SERVER_SOURCES, { path: MAIL_PAGE, source: mailPage }],
      });
      expect(written.outcome, JSON.stringify(written)).toBe("accepted");
      await preview().getByText(EDITED, { exact: true }).waitFor({ timeout: 180_000 });

      // A `/_server` call, served by the host child the thread launched, over serving's store.
      await preview()
        .locator("#run-note")
        .evaluate((button) => (button as HTMLButtonElement).click());
      const result = preview().locator("#result-note");
      await expect
        .poll(async () => (await result.textContent()) ?? "", { timeout: 120_000 })
        .not.toBe("idle");
      expect(JSON.parse((await result.textContent())!)).toEqual({
        created: "string",
        titles: ["note-row"],
      });
      // The host child and the Strada LSP were launched by the authoring thread.
      const launchRows = await events();
      const launchesOf = (part: string) =>
        launchRows
          .filter(
            (row) =>
              row.type === "process-launch" && row.argv?.some((arg) => arg.includes(part)) === true,
          )
          .map((row) => ({ ppid: row.ppid, workerId: row.workerId }));
      const authoring = { ppid: pid, workerId: spawned[0]!.workerId };
      // The edit's first database binding may start a second host child.
      for (const part of ["project-service-host-child", "strada-lsp-server"]) {
        const launches = launchesOf(part);
        expect(launches.length, `${part}: ${JSON.stringify(launchRows)}`).toBeGreaterThan(0);
        expect(launches).toEqual(launches.map(() => authoring));
      }

      await helmAnswers();

      // An in-process restart: a new thread, and the service runs again.
      await edit({ action: "detach" });
      await edit({ action: "lines" });
      const restart = await gateway(
        "/__karst/project/restart",
        "POST",
        {
          "x-karst-project-client": await clientId(),
          origin: harness.origins.preview,
          "content-type": "application/json",
        },
        JSON.stringify({ endRuns: false }),
      );
      expect(restart.status, restart.body).toBe(202);
      const restartLines: string[] = [];
      await expect
        .poll(
          async () => {
            const { lines } = await edit<{ lines: { line: string }[] }>({ action: "lines" });
            restartLines.push(...lines.map((entry) => entry.line));
            return (
              restartLines.includes("service: restarting") &&
              restartLines.includes("service: running")
            );
          },
          { timeout: 180_000, interval: 100 },
        )
        .toBe(true);
      // The first thread exited before the second started, under another id.
      const restarted = await events();
      const [first, second] = authoringSpawns(restarted);
      expect(second, JSON.stringify(restarted)).toBeDefined();
      expect(second!.workerId).not.toBe(first!.workerId);
      const exit = restarted.findIndex(
        (row) => row.type === "worker-exit" && row.pid === pid && row.workerId === first!.workerId,
      );
      expect(exit, JSON.stringify(restarted)).toBeGreaterThan(restarted.indexOf(first!));
      expect(exit).toBeLessThan(restarted.indexOf(second!));
      expect(authoringSpawns(restarted)).toHaveLength(2);
      await helmAnswers();

      // The control export, from history in the restarted thread.
      const exported = await edit<{
        ok: boolean;
        paths?: string[];
        texts?: Record<string, string | null>;
      }>({
        action: "export",
        paths: [MAIL_PAGE, "src/notes.ts"],
      });
      expect(exported, JSON.stringify(exported).slice(0, 2_048)).toMatchObject({
        ok: true,
        texts: { [MAIL_PAGE]: mailPage, "src/notes.ts": SERVER_SOURCES[1].source },
      });
      // The thread deaths, in the same service process run: the requested restart above is no
      // death, so the crash-loop guard counts none yet. The agent detached for that restart attaches
      // again; a `/_server` call makes the restarted thread launch a host child serving it from the
      // SQLite store serving owns.
      await edit({ action: "attach" });
      expect(await addNote()).toMatchObject({ created: "string" });
      const firstThread = authoringSpawns(await events())[1];
      const frame = await (await harness.page
        .frameLocator("#sandbox")
        .locator("#karst-c4-preview")
        .elementHandle())!.contentFrame();
      await frame!.evaluate(watchHolds);
      expect(await frame!.evaluate(() => typeof (globalThis as { c5Hold?: unknown }).c5Hold)).toBe(
        "function",
      );
      await edit({ action: "lines" });
      // Holds the requested restart showed are not a death's.
      holds.length = 0;

      // 1. The thread ends at idle: the frame keeps its release under the hold, and `karst start`
      // restarts the service in the process.
      const idle = await faultThread("c5IdleExit", threadExitExpression("c5IdleExit"));
      await idle.receipt(30_000);
      const diedAt = Date.now();
      const seen: string[] = [];
      await untilLines(seen, "service: restarting", "service: running");
      restartMs = Date.now() - diedAt;

      // 2. Within 60 s the restarted thread ends too: a crash loop, held with `restart-service`.
      // The first death's slower checks follow it, so it lands inside the window.
      await expect.poll(storeLocks, { timeout: 10_000 }).toHaveLength(1);
      const store = await storeLocks();
      const sqliteListens = () =>
        events().then((all) =>
          all.filter(
            (row) => row.type === "channel-listen" && row.address?.endsWith("/sqlite.sock"),
          ),
        );
      const listened = await sqliteListens();
      expect(listened.length).toBeGreaterThan(0);
      let rows = await events();
      const secondThread = authoringSpawns(rows)[2];
      expect(secondThread, JSON.stringify(rows)).toBeDefined();
      expect(
        Date.now() - diedAt,
        "the second death would fall outside the 60 s crash-loop window of the first",
      ).toBeLessThan(55_000);
      const again = await faultThread("c5LoopExit", threadExitExpression("c5LoopExit"));
      await again.receipt(30_000);

      // The crash-loop hold stays shown, beside the release the frame keeps.
      const notice = preview().locator("output[data-project-boot-hold]");
      await expect
        .poll(async () => ((await notice.count()) === 0 ? "" : await notice.textContent()), {
          timeout: 60_000,
        })
        .toContain('{"reason":"crash-loop"}');
      const loopText = (await notice.textContent())!;
      expect(loopText).toContain("KST_AUTHORING_STOPPED_NOT_RESTARTED");
      expect(loopText).toContain("restart-service");
      expect(await preview().getByText(EDITED, { exact: true }).count()).toBe(1);
      expect(holdOf("crash-loop"), JSON.stringify(holds)).toBeDefined();

      // The first death held with `restarting`, and the frame showed it: its open stream carried
      // the hold before `karst start` closed the gateway. The frame kept its release through the
      // restart.
      expect(
        seen.some(
          (line) => line.includes("KST_AUTHORING_STOPPED") && line.includes("(restarting)"),
        ),
        seen.join("\n"),
      ).toBe(true);
      expect(holdOf("restarting"), JSON.stringify(holds)).toBeDefined();
      expect(
        holds.every((hold) => hold.headings.includes(EDITED)),
        JSON.stringify(holds),
      ).toBe(true);
      expect(
        rows.find(
          (row) =>
            row.type === "worker-exit" && row.pid === pid && row.workerId === firstThread!.workerId,
        )?.code,
      ).toBe(70);
      // Every process the dead thread launched (host children, the Strada LSP) ended with it.
      expect(launchedBy(rows, pid, firstThread!.workerId!).launched.length).toBeGreaterThan(0);
      await expect
        .poll(async () => launchedBy(await events(), pid, firstThread!.workerId!).running, {
          timeout: 60_000,
        })
        .toEqual([]);

      rows = await events();
      expect(
        rows.find(
          (row) =>
            row.type === "worker-exit" &&
            row.pid === pid &&
            row.workerId === secondThread!.workerId,
        )?.code,
      ).toBe(70);
      await expect
        .poll(async () => launchedBy(await events(), pid, secondThread!.workerId!).running, {
          timeout: 60_000,
        })
        .toEqual([]);
      // Not restarted: the service process runs on and answers its control channel with the hold.
      await untilLines(seen);
      expect(seen.filter((line) => line === "service: restarting")).toHaveLength(1);
      expect(authoringSpawns(await events())).toHaveLength(3);
      expect((await events()).some((row) => row.type === "process-exit" && row.pid === pid)).toBe(
        false,
      );
      expect(await edit({ action: "inspect" })).toMatchObject({
        ok: false,
        code: "KST_AUTHORING_STOPPED_NOT_RESTARTED",
      });
      // The SQLite store is serving's: it stays open through the death, held by the same Worker,
      // and `sqlite.sock` stays registered (listened no second time, and it accepts a connection).
      expect(await storeLocks()).toEqual(store);
      expect(await sqliteListens()).toEqual(listened);
      expect(await edit({ action: "connect", path: listened.at(-1)!.address })).toEqual({
        connected: true,
      });
      // The agent's detach is refused with the hold.
      const detached = await edit<{ refused?: string }>({
        action: "detach",
        expectRefusal: true,
      });
      expect(detached.refused, JSON.stringify(detached)).toMatch(
        /KST_AUTHORING_STOPPED_NOT_RESTARTED.*crash-loop/u,
      );
    });

    // 3. A stop and start of the runtime (the steps of the page's restart) recovers and reopens the
    // head the first run accepted, and the thread ends while it prepares an edit. After the
    // in-process restart the head is the head before the edit; the edit's retry under its
    // invocation id commits once.
    await run(async () => {
      await preview().getByText(EDITED, { exact: true }).waitFor({ timeout: 180_000 });
      const listed = await edit<{ basis: { snapshot: { head: { seq: number } } } }>({
        action: "tool",
        tool: "source_list",
        toolArguments: { target: { kind: "project" } },
      });
      const before = listed.basis.snapshot.head.seq;
      const invocation = `ati1_b3:${randomBytes(16).toString("hex")}`;
      const retryable = {
        action: "tool",
        tool: "source_edit",
        invocation,
        toolArguments: {
          target: { kind: "project" },
          basis: listed.basis,
          files: [
            {
              kind: "write",
              path: MAIL_PAGE,
              source: `${editedMailPage(starterPage, RETRIED)}// ${MARKER}\n`,
            },
          ],
        },
      };
      const preparing = await faultThread(
        "c5PreparationExit",
        preparationExitExpression(MAIL_PAGE, MARKER, "c5PreparationExit"),
      );
      await edit({ action: "lines" });
      const lost = edit(retryable).then(
        (result) => ({ answered: result }),
        (error: unknown) => ({ failed: String(error) }),
      );
      await preparing.receipt(300_000);
      const seen: string[] = [];
      await untilLines(seen, "service: restarting", "service: running");
      // The call's socket ended with the thread.
      expect(await lost, JSON.stringify(await lost)).toHaveProperty("failed");
      const { seq } = await edit<{ seq: number }>({ action: "attach" });
      // The fault fires on the checker's diagnostic request, which precedes the commit.
      expect(seq).toBe(before);
      type Saved = { savedBasis?: { snapshot: { head: { seq: number } } } };
      const retried = await edit<Saved>(retryable);
      expect(retried.savedBasis?.snapshot.head.seq, JSON.stringify(retried)).toBe(before + 1);
      // A second retry answers the same save and commits nothing.
      const replayed = await edit<Saved>(retryable);
      expect(replayed.savedBasis).toEqual(retried.savedBasis);
      const head = await edit<{ basis: { snapshot: { head: { seq: number } } } }>({
        action: "tool",
        tool: "source_list",
        toolArguments: { target: { kind: "project" }, view: "accepted" },
      });
      expect(head.basis.snapshot.head.seq).toBe(before + 1);
      await preview().getByText(RETRIED, { exact: true }).waitFor({ timeout: 180_000 });
      process.stdout.write(
        `authoring thread death while preparing: head after restart ${seq} (before ${before}); idle death to service: running ${restartMs} ms\n`,
      );
    });
  }, 1_800_000);
});

describe("Helm's Restart in a crash loop on the karstbox page", () => {
  /** The karstbox lifecycle's state (`window.karstPage`, `web/page.js`). */
  const pageState = (page: Page) =>
    page.evaluate(() =>
      (window as unknown as { karstPage: { state(): { screen: string } } }).karstPage.state(),
    );
  /** The service process's stdout tail the page keeps under its debug configuration. */
  const stdout = (page: Page) =>
    page.evaluate(
      () =>
        (window as unknown as { karstPage: { output(): { stdout: string } } }).karstPage.output()
          .stdout,
    );
  /** The editor frame once its shell booted. */
  async function editorFrame(page: Page): Promise<Frame> {
    const handle = await page.waitForSelector("iframe#host-page-preview", { timeout: 300_000 });
    const frame = await handle.contentFrame();
    if (frame === null) throw new Error("the preview frame is absent");
    await frame.waitForSelector("html[data-project-client]", {
      state: "attached",
      timeout: 180_000,
    });
    return frame;
  }

  it("restarts the runtime on one click, which clears the hold and starts a new authoring thread", async () => {
    const image = await ensureImage();
    const harness = await openHarness({
      expected: expected113,
      imageOverride: image,
      args: [`--remote-debugging-port=${KARSTBOX_DEBUGGING_PORT}`],
      karstbox: (origins) => ({
        imageVersion: image.boot.version,
        previewOrigin: origins.preview,
        debug: true,
      }),
    });
    const page = harness.page;
    const frame = page.frameLocator("iframe#host-page-preview");
    const fault = (binding: string) =>
      injectWorkerFault({
        port: KARSTBOX_DEBUGGING_PORT,
        urlIncludes: "host/browser-node/node.js",
        select: AUTHORING_THREAD_SELECTOR,
        binding,
        expression: threadExitExpression(binding),
      });
    const authoringThread = () =>
      runtimeWorker(page.workers(), AUTHORING_ENTRY, false).then(
        () => true,
        () => false,
      );
    try {
      await page.goto(`${harness.origins.sandbox}/`);
      await expect
        .poll(async () => (await pageState(page)).screen, { timeout: 300_000 })
        .toBe("running");
      await editorFrame(page);
      // The page's start names no mode: the service process runs its default, `worker`.
      await expect.poll(authoringThread, { timeout: 120_000 }).toBe(true);

      // Two deaths within 60 s: the first restarts in the process, the second holds `crash-loop`.
      await (await fault("firstDeathExit")).receipt(30_000);
      const diedAt = Date.now();
      await expect
        .poll(
          async () => {
            const text = await stdout(page);
            const restarting = text.lastIndexOf("service: restarting");
            return restarting >= 0 && text.indexOf("service: running", restarting) > restarting;
          },
          { timeout: 120_000, interval: 500 },
        )
        .toBe(true);
      // Measured at the second death, after the target search: the gap the supervisor counts.
      await (await fault("crashLoopExit")).receipt(30_000);
      expect(
        Date.now() - diedAt,
        "the second death fell outside the 60 s crash-loop window of the first",
      ).toBeLessThan(55_000);
      const notice = frame.locator("output[data-project-boot-hold]");
      await expect
        .poll(async () => ((await notice.count()) === 0 ? "" : await notice.textContent()), {
          timeout: 60_000,
        })
        .toContain('{"reason":"crash-loop"}');
      expect(await notice.textContent()).toContain("restart-service");
      // The service process did not exit, so the page still shows its project.
      expect(await pageState(page)).toEqual({ screen: "running" });

      // Helm's Restart: Helm's conversation catalogue is serving's, so it answers under the hold
      // (no turn runs) and one click asks the page to restart; a confirmation would keep the page
      // running.
      // Closed, Helm opens from the dock's Studio button while the dock shows, else the launcher.
      if (!(await frame.locator('[data-helm-tab="settings"]').isVisible()))
        await frame
          .locator(
            '[data-helm-dock-place]:not([data-helm-standalone]) [data-helm-dock-action="studio"], [data-helm-shell-action="open"]',
          )
          .first()
          .click();
      await frame.locator('[data-helm-tab="settings"]').click();
      await frame.locator('[data-settings-panel][data-state="open"]').waitFor({ timeout: 30_000 });
      await frame.locator('[data-page-action="restart"]').click();

      // The page stops and starts the runtime; the restarted project shows no hold.
      await expect
        .poll(async () => (await pageState(page)).screen, { timeout: 60_000, interval: 100 })
        .not.toBe("running");
      await expect
        .poll(async () => (await pageState(page)).screen, { timeout: 300_000 })
        .toBe("running");
      await editorFrame(page);
      await frame.getByText("Restarted.", { exact: true }).waitFor({ timeout: 60_000 });
      expect(await notice.count()).toBe(0);
      // The restarted runtime runs `worker` too.
      await expect.poll(authoringThread, { timeout: 120_000 }).toBe(true);
    } catch (error) {
      console.error(
        "KARSTBOX_RESTART_FAILURE",
        JSON.stringify({
          state: await pageState(page).catch(String),
          dataset: await page
            .evaluate(() => Object.fromEntries(Object.entries(document.documentElement.dataset)))
            .catch(String),
          stdout: (await stdout(page).catch(String)).slice(-8_000),
          log: harness.log.slice(-40),
        }),
      );
      throw error;
    } finally {
      await harness.close();
    }
  }, 900_000);
});
