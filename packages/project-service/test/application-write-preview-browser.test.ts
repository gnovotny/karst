/**
 * A streamed `application_write` on a real project runtime and a real page (Chrome): argument
 * deltas enter through the agent socket's `source-preview` notification as the Pi bridge sends
 * them, the runtime's own preview coordinator (with its `draftOnly` port) prepares each closed
 * entry's prefix, the project's preview delivery publishes it through the browser gateway, and
 * the call's real `tools/call` save ends the preview (`saved()` from the runtime's mutate path).
 * The Pi bridge itself is not run: the test writes its notifications in its order (`start`,
 * deltas, `arguments-end`, the call, `settled`).
 *
 * Deltas are 4 bytes with a pause after each entry closes, as recorded streams arrive. Each case
 * asserts what the page's DOM shows mid-call. One stack, one page for the file; the cases run in
 * order and each leaves the saved page as the next expects.
 */
import { readFile } from "node:fs/promises";
import { loadavg } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import type { WorkSinkV1 } from "@karst/crypto/work";
import { createProjectActivityBus } from "../src/activity.js";
import {
  cleanupLifecycle,
  lifecycleFixture,
  startRuntime,
  waitForServed,
  type Fixture,
  type Lane,
} from "./helpers/program-lifecycle.js";
import { openAgent, openHelmConversation } from "./helpers/ephemeral-runtime.js";

const APP = `import { createSignal } from "solid-js";
export default function App() {
  const [count, setCount] = createSignal(0);
  return <main>
    <h1 id="title">Saved title</h1>
    <p id="second">Saved second</p>
    <button id="count" onClick={() => setCount(count() + 1)}>Count {count()}</button>
  </main>;
}
`;
/** The saved badge: the only `div` child of the app's `main` (the page shell has a `main` of its own). */
const BADGE = "main:has(> #title) > div";
const text = (value: string) => ({ kind: "text", text: value });
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * What the coordinator and delivery counted (`project-service.preview.*`), and the call session's
 * steps by kind and outcome (`preview.step.<kind>[.<outcome>]`, from its `call-session.step`
 * marks), from the start of the file.
 */
const counts: Record<string, number> = {};
const count = (name: string) => counts[`project-service.preview.${name}`] ?? 0;
const workGlobal = globalThis as typeof globalThis & { __karstWorkSinkV1?: WorkSinkV1 };
const previousSink = workGlobal.__karstWorkSinkV1;
/** Preview faults the runtime logs (`source-preview` activity notes). */
const previewNotes: string[] = [];
/** The heading's closing-brace-to-DOM delay, per sample, measured in this harness. */
const paintSamples: { readonly ms: number; readonly load: readonly number[] }[] = [];

let fixture: Fixture;
let lane: Lane;
let agent: Awaited<ReturnType<typeof openAgent>>;
let browser: Browser | undefined;
let page: Page;
const pageErrors: string[] = [];
/** Each `/m/` module path the current page requested, in order, and how many it requested to boot. */
const moduleRequests: string[] = [];
let bootRequests = 0;
let invocation = 0x7100;
let badge: string;
/** The Helm conversation whose Pi the agent claims to be, when the stack has one. */
let chat: Awaited<ReturnType<typeof openHelmConversation>> | undefined;

/**
 * Starts a stack and opens its page (`expect.poll` runs only inside a test). `confirmations`: the
 * save asks before a removal, and the saved page renders a catalog instance to remove; without
 * it the project keeps the default admission, which asks nothing. `helm`: the agent's calls are a
 * Helm conversation's (`chat`), so a held prefix asks the person there; otherwise no conversation
 * owns them and a held prefix asks nothing.
 */
async function setup(confirmations: boolean, helm = false): Promise<void> {
  workGlobal.__karstWorkSinkV1 ??= {
    count(name, amount) {
      if (
        name.startsWith("project-service.preview.") ||
        name.startsWith("project-service.database-attach.")
      )
        counts[name] = (counts[name] ?? 0) + amount;
    },
    span() {},
    mark(name, fields) {
      if (name !== "project-service.call-session.step") return;
      for (const key of [`step.${fields?.kind}`, `step.${fields?.kind}.${fields?.outcome}`])
        counts[`project-service.preview.${key}`] =
          (counts[`project-service.preview.${key}`] ?? 0) + 1;
    },
  };
  fixture = await lifecycleFixture(
    { "src/app.tsx": APP },
    {
      delivery: { ssr: false },
      execution: { defaultExecutor: "interpreter", interpreterProfile: "relaxed" },
      ...(confirmations ? { admission: { confirmations: { enabled: true, removals: true } } } : {}),
      agent: { protocols: ["source-edit"] },
    },
    [],
    { builtCatalog: true },
  );
  const activity = createProjectActivityBus();
  activity.subscribe((event) => {
    if (event.kind === "note" && event.component === "source-preview")
      previewNotes.push(event.message);
  });
  lane = await startRuntime(fixture, { activity });
  await waitForServed(lane, 0);
  chat = helm ? await openHelmConversation(lane.runtime.browserUrl) : undefined;
  agent = await openAgent(
    fixture.project,
    chat === undefined ? undefined : { client: "pi", key: chat.id },
  );
  if (confirmations) {
    // The saved page renders a catalog instance (the removal case's) and links the catalog library.
    const created = await agent.call(
      "application_write",
      {
        operations: [
          {
            kind: "instance.create",
            template: { library: "BadgeElement" },
            fills: { round: { kind: "literal", value: true } },
            placement: {
              kind: "jsx",
              parent: { kind: "component", path: "src/app.tsx", name: "App" },
              placement: { kind: "last" },
            },
          },
        ],
      },
      ++invocation,
    );
    expect(created, JSON.stringify(created)).toMatchObject({ status: "saved" });
    badge = created.entries[0].instance.id;
    await waitForServed(lane, 1);
  }
  browser ??= await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  page = await browser.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  moduleRequests.length = 0;
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/m/")) moduleRequests.push(path);
  });
  await page.goto(lane.runtime.browserUrl);
  await expect
    .poll(() => page.locator("#title").textContent(), { timeout: 60_000 })
    .toBe("Saved title");
  await expect
    .poll(() => page.locator(BADGE).count(), { timeout: 60_000 })
    .toBe(confirmations ? 1 : 0);
  // Page state a preview keeps: the count survives every paint and revert below.
  await page.locator("#count").click();
  await expect.poll(() => page.locator("#count").textContent()).toBe("Count 1");
  bootRequests = moduleRequests.length;
}
let started: Promise<void> | undefined;
/** The confirming stack the first four cases share. */
const ready = () => (started ??= setup(true));
let plainStarted: Promise<void> | undefined;
/**
 * The default-admission stack the last two cases of the first file block share. Its own: with
 * confirmations on, a prefix adding a query asks (`external-auth-effect-widening`) and holds
 * before delivery; the default admission asks nothing.
 */
const plain = () =>
  (plainStarted ??= (async () => {
    if (started !== undefined) {
      await started.catch(() => undefined);
      agent.close();
      await page.close();
      await cleanupLifecycle();
    }
    await setup(false);
  })());

afterAll(async () => {
  if (previousSink === undefined) delete workGlobal.__karstWorkSinkV1;
  else workGlobal.__karstWorkSinkV1 = previousSink;
  agent?.close();
  chat?.close();
  await browser?.close();
  await cleanupLifecycle();
  if (paintSamples.length > 0)
    console.log(`APPLICATION_WRITE_PREVIEW_PAINT ${JSON.stringify(paintSamples)}`);
}, 120_000);

/** The heading and paragraph texts and the badge count, every time any changes, from now on. */
async function observe(): Promise<void> {
  await page.evaluate(() => {
    type Row = { at: number; title: string | null; second: string | null; badges: number };
    const seen: Row[] = [];
    const scope = window as unknown as { __seen: Row[]; __observer?: MutationObserver };
    scope.__observer?.disconnect();
    scope.__seen = seen;
    const read = () => ({
      title: document.querySelector("#title")?.textContent ?? null,
      second: document.querySelector("#second")?.textContent ?? null,
      badges: document.querySelectorAll("main:has(> #title) > div").length,
    });
    let last = JSON.stringify(read());
    scope.__observer = new MutationObserver(() => {
      const now = read();
      const key = JSON.stringify(now);
      if (key === last) return;
      last = key;
      seen.push({ at: Date.now(), ...now });
    });
    scope.__observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });
}
const seen = () =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          __seen: { at: number; title: string | null; second: string | null; badges: number }[];
        }
      ).__seen,
  );
const titleOf = () => page.locator("#title").textContent();
/** The release the page's shell serves. */
const version = () =>
  page.locator("div[data-project-application]").getAttribute("data-project-version");
const secondOf = () => page.locator("#second").textContent();

/** `App`'s element addresses at the current basis. */
async function sites(): Promise<{ title: string; second: string }> {
  const read = await agent.call(
    "application_read",
    { node: "decl:app#App", elements: true },
    ++invocation,
  );
  const elements = read.elements as readonly { head: { tag?: string }; address: string }[];
  const of = (tag: string) => {
    const found = elements.find((site) => site.head.tag === tag);
    if (found === undefined) throw new Error(`no <${tag}> in ${JSON.stringify(read)}`);
    return found.address;
  };
  return { title: of("h1"), second: of("p") };
}

/** What the call must not have moved: the accepted head and the saved source on disk. */
async function saved() {
  return {
    accepted: lane.session.acceptedSnapshot(),
    source: await readFile(join(fixture.project.root, "src/app.tsx"), "utf8"),
  };
}

/**
 * One streamed call, sent as the Pi bridge sends it: `start`, the argument text in 4-byte deltas
 * 5 ms apart (an entry's closing brace ends its delta), `arguments-end`, the call, `settled`.
 * `through(index)` returns once entry `index`'s closing brace is sent and nothing after it;
 * `closedAt` keeps when.
 */
function streamed(operations: readonly object[]) {
  const id = ++invocation;
  const args = { target: { kind: "project" }, operations };
  const head = '{"target":{"kind":"project"},"operations":[';
  const ends: number[] = [];
  let source = head;
  for (const [index, entry] of operations.entries()) {
    source += (index === 0 ? "" : ",") + JSON.stringify(entry);
    ends.push(source.length);
  }
  source += "]}";
  expect(JSON.parse(source)).toEqual(args);
  let cursor = 0;
  const closedAt: number[] = [];
  let sentAt = 0;
  const sendTo = async (end: number) => {
    while (cursor < end) {
      const next = Math.min(cursor + 4, end);
      agent.notify({ phase: "delta", delta: source.slice(cursor, next) }, id);
      sentAt = Date.now();
      cursor = next;
      await sleep(5);
    }
  };
  return {
    closedAt,
    start: () => agent.notify({ phase: "start", toolName: "application_write" }, id),
    /** Streams through entry `index`'s closing brace. */
    async through(index: number) {
      await sendTo(ends[index]!);
      closedAt[index] = sentAt;
    },
    /** Streams half of entry `index`, after the separator. */
    async into(index: number) {
      const from = ends[index - 1]!;
      await sendTo(from + Math.floor((ends[index]! - from) / 2));
    },
    async rest() {
      await sendTo(source.length);
      agent.notify({ phase: "arguments-end" }, id);
    },
    call: () => agent.call("application_write", args, id),
    settled: () => agent.notify({ phase: "settled" }, id),
    cancel: () => agent.notify({ phase: "cancel" }, id),
  };
}

/** Waits for the title to read `expected` and records the delay from `sentAt` to its first change. */
async function paints(expected: string, sentAt: number): Promise<void> {
  await expect.poll(titleOf, { timeout: 30_000, interval: 20 }).toBe(expected);
  const changed = (await seen()).find((row) => row.title === expected);
  if (changed !== undefined)
    paintSamples.push({ ms: changed.at - sentAt, load: loadavg().map((v) => +v.toFixed(2)) });
}

/** Waits until `name`'s count reaches `target`. */
async function counted(name: string, target: number): Promise<void> {
  await expect
    .poll(() => count(name), { timeout: 30_000, interval: 20 })
    .toBeGreaterThanOrEqual(target);
}

describe("a streamed application_write in Chrome", () => {
  it("paints each closed entry before the call ends, and the save hands over with no flash", async () => {
    await ready();
    const at = await sites();
    const before = await saved();
    await observe();
    const call = streamed([
      { kind: "jsx.content.set", target: at.title, content: text("Streamed title") },
      { kind: "jsx.content.set", target: at.second, content: text("Streamed second") },
    ]);
    call.start();
    await call.through(0);
    await paints("Streamed title", call.closedAt[0]!);
    expect(await secondOf()).toBe("Saved second");
    expect(await saved()).toEqual(before);
    await call.through(1);
    await expect.poll(secondOf, { timeout: 30_000 }).toBe("Streamed second");
    expect(await titleOf()).toBe("Streamed title");
    expect(await saved()).toEqual(before);
    await call.rest();
    // What the shell names while the preview shows; the save's release names another.
    const shown = await version();
    const result = await call.call();
    expect(result, JSON.stringify(result)).toMatchObject({ status: "saved", diagnostics: [] });
    call.settled();
    await waitForServed(lane, before.accepted.head.seq + 1);
    // The page takes the save's release in place of the preview.
    await expect.poll(version, { timeout: 30_000 }).not.toBe(shown);
    await sleep(500);
    expect(await titleOf()).toBe("Streamed title");
    expect(await secondOf()).toBe("Streamed second");
    expect(await page.locator("#count").textContent()).toBe("Count 1");
    // Every state the texts passed through from the first paint on: one per entry, and none at
    // the hand-over, so the saved texts never return.
    expect((await seen()).map(({ title, second, badges }) => ({ title, second, badges }))).toEqual([
      { title: "Streamed title", second: "Saved second", badges: 1 },
      { title: "Streamed title", second: "Streamed second", badges: 1 },
    ]);
    const after = await saved();
    expect(after.accepted.head.seq).toBe(before.accepted.head.seq + 1);
    expect(after.source).toContain("Streamed title");
    expect(after.source).toContain("Streamed second");
    expect(previewNotes).toEqual([]);
    expect(pageErrors).toEqual([]);
  }, 300_000);

  it("keeps the first entry painted past a refused later entry until the call ends, then reverts", async () => {
    await ready();
    const at = await sites();
    const before = await saved();
    await observe();
    const refusedBefore = count("step.application.refused");
    const call = streamed([
      { kind: "jsx.content.set", target: at.title, content: text("Refused title") },
      { kind: "collection.field.add", collection: "absent", fields: [{ name: "x", type: "text" }] },
    ]);
    call.start();
    await call.through(0);
    await paints("Refused title", call.closedAt[0]!);
    await call.through(1);
    await counted("step.application.refused", refusedBefore + 1);
    await call.rest();
    await sleep(500);
    expect(await titleOf()).toBe("Refused title");
    const result = await call.call();
    expect(result, JSON.stringify(result)).toMatchObject({ status: "refused" });
    // The call has returned and not yet settled: the paint stays.
    expect(await titleOf()).toBe("Refused title");
    call.settled();
    await expect.poll(titleOf, { timeout: 30_000 }).toBe("Streamed title");
    expect(await secondOf()).toBe("Streamed second");
    expect(await page.locator("#count").textContent()).toBe("Count 1");
    expect((await seen()).map((row) => row.title)).toEqual(["Refused title", "Streamed title"]);
    expect(await saved()).toEqual(before);
    expect(previewNotes).toEqual([]);
    expect(pageErrors).toEqual([]);
  }, 300_000);

  it("reverts a call cut off after its first entry painted", async () => {
    await ready();
    const at = await sites();
    const before = await saved();
    await observe();
    const call = streamed([
      { kind: "jsx.content.set", target: at.title, content: text("Cancelled title") },
      { kind: "jsx.content.set", target: at.second, content: text("Cancelled second") },
    ]);
    call.start();
    await call.through(0);
    await paints("Cancelled title", call.closedAt[0]!);
    await call.into(1);
    call.cancel();
    await expect.poll(titleOf, { timeout: 30_000 }).toBe("Streamed title");
    expect(await secondOf()).toBe("Streamed second");
    expect((await seen()).map((row) => row.second)).not.toContain("Cancelled second");
    expect(await saved()).toEqual(before);
    expect(previewNotes).toEqual([]);
    expect(pageErrors).toEqual([]);
  }, 300_000);

  it("paints a class the saved sheet lacks under the candidate's sheet, keeps it past a refused entry, and a cancel restores the saved sheets", async () => {
    await ready();
    const at = await sites();
    const before = await saved();
    const carriedBefore = count("style-carried");
    /** Whether an adopted sheet holds a rule for `selector`, at any layer or media depth. */
    const hasRule = (selector: string) =>
      page.evaluate((wanted) => {
        const walk = (rules: CSSRuleList): boolean =>
          [...rules].some(
            (rule) =>
              (rule instanceof CSSStyleRule && rule.selectorText === wanted) ||
              ("cssRules" in rule && walk((rule as CSSGroupingRule).cssRules)),
          );
        return document.adoptedStyleSheets.some((sheet) => walk(sheet.cssRules));
      }, selector);
    /** `#second`'s computed letter-spacing as a share of its font size. */
    const spacing = () =>
      page.evaluate(() => {
        const style = getComputedStyle(document.querySelector("#second")!);
        const ratio = parseFloat(style.letterSpacing) / parseFloat(style.fontSize);
        return Number.isNaN(ratio) ? style.letterSpacing : Math.round(ratio * 1000) / 1000;
      });
    // The page's adopted sheets, kept to compare identities after the cancel.
    await page.evaluate(() => {
      (window as unknown as { __sheets: CSSStyleSheet[] }).__sheets = [
        ...document.adoptedStyleSheets,
      ];
    });
    const sameSheets = () =>
      page.evaluate(() => {
        const kept = (window as unknown as { __sheets: CSSStyleSheet[] }).__sheets;
        const now = document.adoptedStyleSheets;
        return now.length === kept.length && now.every((sheet, index) => sheet === kept[index]);
      });
    // A class no saved source uses (the linked catalog's sheet has `tracking-widest`).
    expect(await hasRule(".tracking-wider")).toBe(false);
    const savedSpacing = await spacing();
    expect(savedSpacing).not.toBe(0.05);
    const refusedBefore = count("step.application.refused");
    const call = streamed([
      {
        kind: "jsx.property.set",
        target: at.second,
        name: "class",
        valueExpression: '"tracking-wider"',
      },
      { kind: "collection.field.add", collection: "absent", fields: [{ name: "x", type: "text" }] },
    ]);
    call.start();
    await call.through(0);
    await expect
      .poll(() => page.locator("#second").getAttribute("class"), { timeout: 30_000 })
      .toBe("tracking-wider");
    // Styled in the task that made the class: never painted under the saved sheet.
    expect(await spacing()).toBe(0.05);
    expect(await hasRule(".tracking-wider")).toBe(true);
    expect(count("style-carried")).toBe(carriedBefore + 1);
    await call.through(1);
    await counted("step.application.refused", refusedBefore + 1);
    await sleep(500);
    expect(await spacing()).toBe(0.05);
    call.cancel();
    await expect
      .poll(() => page.locator("#second").getAttribute("class"), { timeout: 30_000 })
      .toBeNull();
    expect(await spacing()).toBe(savedSpacing);
    expect(await hasRule(".tracking-wider")).toBe(false);
    expect(await sameSheets()).toBe(true);
    expect(count("held.style-assets")).toBe(0);
    expect(await saved()).toEqual(before);
    expect(previewNotes).toEqual([]);
    expect(pageErrors).toEqual([]);
  }, 300_000);

  it("paints a prefix only type errors refuse, and reverts it when the call ends without a save", async () => {
    await ready();
    const at = await sites();
    const before = await saved();
    const titleAttribute = () => page.locator("#second").getAttribute("title");
    expect(await titleAttribute()).toBeNull();
    const call = streamed([
      {
        kind: "jsx.property.set",
        target: at.second,
        name: "title",
        // A type error (a string asserted as a number) that runs as its checked twin would.
        valueExpression: '"Typed second" as number',
      },
    ]);
    call.start();
    await call.through(0);
    await expect.poll(titleAttribute, { timeout: 30_000 }).toBe("Typed second");
    await call.rest();
    const result = await call.call();
    expect(result, JSON.stringify(result)).toMatchObject({ status: "refused" });
    expect(
      new Set((result.diagnostics as readonly { code: string }[]).map((row) => row.code)),
    ).toEqual(new Set(["KST_TYPE_ERROR"]));
    // The call has returned and not yet settled: the paint stays.
    expect(await titleAttribute()).toBe("Typed second");
    call.settled();
    await expect.poll(titleAttribute, { timeout: 30_000 }).toBeNull();
    expect(await page.locator("#count").textContent()).toBe("Count 1");
    expect(await saved()).toEqual(before);
    expect(previewNotes).toEqual([]);
    expect(pageErrors).toEqual([]);
  }, 300_000);

  it("holds from a removal the save would confirm: the entry before stays painted, nothing after paints", async () => {
    await ready();
    const at = await sites();
    const before = await saved();
    await observe();
    const held = count("step.application.held");
    const call = streamed([
      { kind: "jsx.content.set", target: at.title, content: text("Held title") },
      { kind: "instance.remove", id: badge },
      { kind: "jsx.content.set", target: at.second, content: text("After removal") },
    ]);
    call.start();
    await call.through(0);
    await paints("Held title", call.closedAt[0]!);
    await call.through(1);
    await counted("step.application.held", held + 1);
    const stepped = count("step.application");
    await call.through(2);
    await call.rest();
    await sleep(1_000);
    // The stopped call prepares nothing more; the removed badge is still on the page.
    expect(count("step.application")).toBe(stepped);
    expect(await titleOf()).toBe("Held title");
    expect(await secondOf()).toBe("Streamed second");
    expect(await page.locator(BADGE).count()).toBe(1);
    const result = await call.call();
    expect(result, JSON.stringify(result)).toMatchObject({ status: "confirmation-required" });
    call.settled();
    await expect.poll(titleOf, { timeout: 30_000 }).toBe("Streamed title");
    const rows = await seen();
    expect(rows.map((row) => row.title)).toEqual(["Held title", "Streamed title"]);
    expect(rows.every((row) => row.badges === 1 && row.second === "Streamed second")).toBe(true);
    expect(await saved()).toEqual(before);
    expect(previewNotes).toEqual([]);
    expect(pageErrors).toEqual([]);
  }, 300_000);

  it("paints a first collection's prefix under the saved server (no server code), and previews the list's first catalog binding over it on a provisional generation, carrying the candidate's link", async () => {
    await plain();
    const at = await sites();
    const before = await saved();
    await observe();
    const start = { ...counts };
    const call = streamed([
      { kind: "jsx.content.set", target: at.title, content: text("Limit title") },
      {
        kind: "collection.create",
        name: "book",
        fields: [{ name: "title", type: "text", required: true }],
        path: "src/books.ts",
      },
      {
        kind: "instance.create",
        template: { library: "RecordList" },
        fills: { collection: { ref: 1 }, titleField: { kind: "field-path", path: ["title"] } },
        placement: { kind: "new-module", path: "src/books-list.tsx" },
      },
      // The list's required presentation folds into its create: this prefix adds the query.
      {
        kind: "instance.update",
        id: { ref: 2 },
        changes: { fills: { presentation: { kind: "literal", value: "table" } } },
      },
    ]);
    call.start();
    await call.through(0);
    await paints("Limit title", call.closedAt[0]!);
    const delta = () =>
      Object.fromEntries(
        Object.entries(counts)
          .map(([name, value]) => [name, value - (start[name] ?? 0)] as const)
          .filter(([, value]) => value !== 0),
      );
    /** Waits for the call's steps to have ended in one of `outcomes` `times` since it started. */
    const outcome = async (outcomes: readonly string[], times: number) => {
      const deadline = Date.now() + 30_000;
      const ended = () =>
        outcomes.reduce(
          (sum, name) => sum + (delta()[`project-service.preview.step.application.${name}`] ?? 0),
          0,
        );
      while (ended() < times) {
        if (Date.now() > deadline)
          throw new Error(
            `${outcomes.join(", ")} never marked ${times}: ${JSON.stringify(delta())}`,
          );
        await sleep(20);
      }
    };
    /** A prefix delivery took: painted, or held by delivery. */
    const handed = ["painted", "delivery-held"];
    // Each entry's prefix settles before the next entry streams, so none is superseded.
    await call.through(1);
    await outcome(handed, 2);
    await call.through(2);
    await outcome(["refused"], 1);
    await call.through(3);
    await outcome(handed, 3);
    // Delivery counts its hold after the prefix is handed to it.
    const tally = delta();
    // The collection's prefix moves only the collection generation, and neither side runs
    // authored server code: it paints under the saved server. The incomplete list's prefix refused.
    // The list's binds the catalog library, which the saved page does not link: it carries the
    // candidate's link, and its server boots as a provisional generation, for which the lifecycle
    // attaches the database.
    expect(
      Object.fromEntries(
        Object.entries(tally).filter(([name]) => name.startsWith("project-service.preview.held.")),
      ),
    ).toEqual({});
    expect(tally["project-service.preview.step.application.painted"]).toBe(3);
    expect(tally["project-service.preview.libraries-carried"]).toBe(1);
    expect(tally["project-service.database-attach.preview"]).toBe(1);
    expect(await titleOf()).toBe("Limit title");
    expect(await secondOf()).toBe("Saved second");
    call.cancel();
    await expect.poll(titleOf, { timeout: 30_000 }).toBe("Saved title");
    expect((await seen()).map((row) => row.title)).toEqual(["Limit title", "Saved title"]);
    expect(await saved()).toEqual(before);
    expect(previewNotes).toEqual([]);
    expect(pageErrors).toEqual([]);
  }, 300_000);

  it("paints a first catalog import from the candidate's carried link, reverts it, and its release relinks in place without fetching a module again", async () => {
    // The previous case's stack: its saved page still links no catalog library.
    await plain();
    const before = await saved();
    await observe();
    const carried = count("libraries-carried");
    const badge = {
      kind: "instance.create",
      template: { library: "BadgeElement" },
      fills: { round: { kind: "literal", value: true } },
      placement: {
        kind: "jsx",
        parent: { kind: "component", path: "src/app.tsx", name: "App" },
        placement: { kind: "last" },
      },
    };
    const cancelled = streamed([badge]);
    cancelled.start();
    await cancelled.through(0);
    await expect.poll(() => page.locator(BADGE).count(), { timeout: 30_000 }).toBe(1);
    expect(count("libraries-carried")).toBe(carried + 1);
    // The page loaded the link's closure after it booted, for a preview.
    expect(moduleRequests.length).toBeGreaterThan(bootRequests);
    cancelled.cancel();
    await expect.poll(() => page.locator(BADGE).count(), { timeout: 30_000 }).toBe(0);
    expect(await saved()).toEqual(before);
    const saving = streamed([badge]);
    saving.start();
    await saving.through(0);
    await expect.poll(() => page.locator(BADGE).count(), { timeout: 30_000 }).toBe(1);
    expect(count("libraries-carried")).toBe(carried + 2);
    await saving.rest();
    const shown = await version();
    const loaded = new Set(moduleRequests);
    const savedAt = moduleRequests.length;
    const result = await saving.call();
    expect(result, JSON.stringify(result)).toMatchObject({ status: "saved", diagnostics: [] });
    saving.settled();
    await waitForServed(lane, before.accepted.head.seq + 1);
    await expect.poll(version, { timeout: 30_000 }).not.toBe(shown);
    await sleep(500);
    // In place: the page keeps its state, and the release's link is the one the preview loaded.
    expect(await page.locator(BADGE).count()).toBe(1);
    expect(await page.locator("#count").textContent()).toBe("Count 1");
    expect(moduleRequests.slice(savedAt).filter((path) => loaded.has(path))).toEqual([]);
    expect((await seen()).map((row) => row.badges)).toEqual([1, 0, 1]);
    expect(previewNotes).toEqual([]);
    expect(pageErrors).toEqual([]);
  }, 300_000);
});

describe("a streamed application_write that asks the person in Helm", () => {
  it("asks on the call's conversation before a removal; the person's yes paints it before the call ends and carries to the save", async () => {
    // Its own stack: the agent's calls claim a Helm conversation as their Pi (its id is the
    // attachment key), so a prefix the save would confirm asks there instead of stopping.
    if ((fixture as Fixture | undefined) !== undefined) {
      await started?.catch(() => undefined);
      agent.close();
      chat?.close();
      await page.close();
      await cleanupLifecycle();
    }
    await setup(true, true);
    const conversation = chat!;
    const at = await sites();
    const before = await saved();
    await observe();
    const held = count("step.application.held");
    const call = streamed([
      { kind: "jsx.content.set", target: at.title, content: text("Asked title") },
      { kind: "instance.remove", id: badge },
      { kind: "jsx.content.set", target: at.second, content: text("After removal") },
    ]);
    call.start();
    await call.through(0);
    await paints("Asked title", call.closedAt[0]!);
    // [1,2] removes the badge, which the save would confirm: the call's tool row asks.
    await call.through(1);
    await expect.poll(() => conversation.previewQuestions().length, { timeout: 30_000 }).toBe(1);
    const [question] = conversation.previewQuestions();
    expect(question).toMatchObject({
      kind: "preview",
      sessionId: conversation.id,
      toolCallId: expect.stringMatching(/^call-/u),
      admission: { reasons: ["removes-authored-objects"], allowed: [], more: 0 },
    });
    // The badge's element in `App` and the instance module it removes with it, each a subject.
    const subjects = question!.admission!.total;
    expect(question!.admission!.asked).toHaveLength(subjects);
    expect(question!.admission!.asked).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "element", path: "src/app.tsx", name: "App" }),
        expect.objectContaining({ kind: "declaration", name: "BadgeElement" }),
      ]),
    );
    // [1,2,3] prepares while the question is open, holds on the same subject and paints nothing.
    await call.through(2);
    await counted("step.application.held", held + 2);
    await sleep(500);
    expect(conversation.previewQuestions().map((open) => open.questionId)).toEqual([
      question!.questionId,
    ]);
    expect(await page.locator(BADGE).count()).toBe(1);
    expect(await secondOf()).toBe("Saved second");
    // The person allows it: the newest prefix prepares again and paints before the call ends.
    const answered = await conversation.answer(question!.questionId, { consent: true });
    expect(answered, JSON.stringify(answered)).toMatchObject({
      ok: true,
      command: "answer_preview",
      data: { status: "taken" },
    });
    await expect.poll(() => page.locator(BADGE).count(), { timeout: 30_000 }).toBe(0);
    await expect.poll(secondOf, { timeout: 30_000 }).toBe("After removal");
    expect(await titleOf()).toBe("Asked title");
    expect(conversation.previewQuestions()).toEqual([]);
    expect(await saved()).toEqual(before);
    // The save carries the consent: saved with KST_PREVIEW_ANSWERS_AT_SAVE `applied`, and nothing is asked again.
    await call.rest();
    const result = await call.call();
    expect(result, JSON.stringify(result)).toMatchObject({ status: "saved" });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_PREVIEW_ANSWERS_AT_SAVE",
        repair: expect.objectContaining({
          params: expect.objectContaining({
            reason: "applied",
            reasons: ["removes-authored-objects"],
            count: subjects,
          }),
        }),
      }),
    ]);
    call.settled();
    await waitForServed(lane, before.accepted.head.seq + 1);
    await sleep(500);
    expect(conversation.previewQuestions()).toEqual([]);
    expect(await page.locator(BADGE).count()).toBe(0);
    expect(await titleOf()).toBe("Asked title");
    expect(await secondOf()).toBe("After removal");
    expect(await page.locator("#count").textContent()).toBe("Count 1");
    // The badge never returns once gone, and the saved texts never show again.
    const rows = await seen();
    const gone = rows.findIndex((row) => row.badges === 0);
    expect(gone).toBeGreaterThan(0);
    expect(rows.slice(gone).every((row) => row.badges === 0)).toBe(true);
    expect(rows.every((row) => row.title === "Asked title")).toBe(true);
    const after = await saved();
    expect(after.accepted.head.seq).toBe(before.accepted.head.seq + 1);
    expect(after.source).toContain("After removal");
    expect(previewNotes).toEqual([]);
    expect(pageErrors).toEqual([]);
  }, 300_000);
});
