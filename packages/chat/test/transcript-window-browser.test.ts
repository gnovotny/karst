/**
 * The transcript's window in Chrome, with real layout and ResizeObservers, which jsdom cannot stand
 * in for: the transcript bench page (`tools/transcript-bench`, a production build of the real
 * `Transcript` in Helm's log and stylesheet) runs one `probe` case per fresh page.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Playwright comes through the bench's `page.mjs` (the browser runtime's copy): the parts used here.
interface Page {
  goto(url: string): Promise<unknown>;
  waitForFunction(check: () => boolean): Promise<unknown>;
  evaluate<R, A>(run: (arg: A) => R, arg: A): Promise<Awaited<R>>;
  on(event: "pageerror", listener: (error: Error) => void): void;
  waitForTimeout(ms: number): Promise<void>;
  readonly mouse: {
    move(x: number, y: number): Promise<void>;
    wheel(deltaX: number, deltaY: number): Promise<void>;
  };
  close(): Promise<void>;
}
interface Browser {
  newPage(options: { readonly viewport: { width: number; height: number } }): Promise<Page>;
  close(): Promise<void>;
}
interface BenchPage {
  readonly chromium: {
    launch(options: { readonly channel: string; readonly headless: boolean }): Promise<Browser>;
  };
  buildPage(options: { readonly out: string; readonly minify?: boolean }): Promise<void>;
  servePage(out: string): Promise<{ readonly url: string; close(): Promise<void> }>;
}

let out: string;
let server: Awaited<ReturnType<BenchPage["servePage"]>>;
let browser: Browser;

beforeAll(async () => {
  const page = (await import(
    pathToFileURL(join(import.meta.dirname, "../../../tools/transcript-bench/page.mjs")).href
  )) as BenchPage;
  out = await mkdtemp(join(tmpdir(), "karst-transcript-window-"));
  await page.buildPage({ out, minify: false });
  server = await page.servePage(out);
  browser = await page.chromium.launch({ channel: "chrome", headless: true });
}, 120_000);
afterAll(async () => {
  await browser?.close();
  await server?.close();
  if (out !== undefined) await rm(out, { recursive: true, force: true });
});

/** Runs `run` on a fresh 1400 x 900 bench page; the page throws nothing. */
async function onPage<T>(run: (page: Page) => Promise<T>): Promise<T> {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto(server.url);
    await page.waitForFunction(() => (globalThis as { benchReady?: boolean }).benchReady === true);
    const result = await run(page);
    expect(errors).toEqual([]);
    return result;
  } finally {
    await page.close();
  }
}

/** Runs `probe[name](arg)` on a fresh page. */
function probe<T>(name: string, arg?: number): Promise<T> {
  return onPage(
    async (page) =>
      (await page.evaluate(
        ([probeName, probeArg]) =>
          (globalThis as unknown as { probe: Record<string, (arg?: number) => Promise<unknown>> })
            .probe[probeName]!(probeArg),
        [name, arg] as const,
      )) as T,
  );
}

/** What the bench's `motionProbe` recorded (`tools/transcript-bench/main.tsx`, `motionResult`). */
interface Motion {
  readonly frames: number;
  readonly wheels: number;
  readonly trusted: boolean;
  readonly followedFrames: number;
  readonly jumps: readonly { readonly at: number; readonly px: number; readonly row: string }[];
  readonly gaps: readonly number[];
  readonly shifts: readonly {
    readonly at: number;
    readonly moves: readonly number[];
    readonly corrected: number;
  }[];
  readonly unexplained: readonly unknown[];
}
/** The bench's `motionProbe`, as the page sees it. */
interface MotionPage {
  readonly motionProbe: {
    start(turns: number, streaming: boolean): Promise<{ x: number; y: number }>;
    where(): { following: boolean };
    still(): Promise<number>;
    motion(): Promise<Motion>;
    follow(turns: number): Promise<Motion>;
  };
}

/**
 * Scrolls a chat of 100 turns with a real wheel, a 100 px notch about every frame, while the page
 * records each frame: up 60 notches (rows mounting above the view for the first time), down until
 * the log follows its end again, up 60 again (rows measured before), and down to the end again.
 * Returns the recording and when the first pass up ended.
 */
function wheelThrough(
  streaming: boolean,
): Promise<{ readonly motion: Motion; readonly firstPassEnd: number }> {
  return onPage(async (page) => {
    const at = await page.evaluate(
      (stream) => (globalThis as unknown as MotionPage).motionProbe.start(100, stream),
      streaming,
    );
    await page.mouse.move(at.x, at.y);
    const notches = async (deltaY: number, count: number): Promise<void> => {
      for (let notch = 0; notch < count; notch += 1) {
        await page.mouse.wheel(0, deltaY);
        await page.waitForTimeout(16);
      }
    };
    const toEnd = async (): Promise<void> => {
      for (let round = 0; round < 40; round += 1) {
        const where = await page.evaluate(
          () => (globalThis as unknown as MotionPage).motionProbe.where(),
          undefined,
        );
        if (where.following) return;
        await notches(100, 10);
      }
      throw new Error("the wheel did not bring the log back to its end");
    };
    await notches(-100, 60);
    // The pass ends once the wheel's scroll animation did, a later frame under load.
    const firstPassEnd = await page.evaluate(
      () => (globalThis as unknown as MotionPage).motionProbe.still(),
      undefined,
    );
    await toEnd();
    await notches(-100, 60);
    await toEnd();
    const motion = await page.evaluate(
      () => (globalThis as unknown as MotionPage).motionProbe.motion(),
      undefined,
    );
    return { motion, firstPassEnd };
  });
}

describe("the transcript window in Chrome", () => {
  it("keeps the view still when a row the first render mounted grows wholly above it", async () => {
    const result = await probe<{ following: boolean; moved: number }>("growAbove");
    expect(result.following).toBe(false);
    expect(Math.abs(result.moved)).toBeLessThanOrEqual(1);
  });

  it("keeps measuring rows a long jump moved, so one growing above the view keeps it still", async () => {
    for (const by of [7_000, 9_000]) {
      const result = await probe<{ unobservedMounted: number; mounted: boolean; moved: number }>(
        "movedRows",
        by,
      );
      expect(result.unobservedMounted).toBe(0);
      expect(result.mounted).toBe(true);
      expect(Math.abs(result.moved)).toBeLessThanOrEqual(1);
    }
  });

  it("anchors the row the view's top cuts on its first element in view", async () => {
    type Moved = { following: boolean; inner: number; next: number; scrolled: number };
    // Content inserted at the row's start, above the view's top: what is in view stays put.
    const inserted = await probe<Moved>("growCut", 0);
    expect(inserted.following).toBe(false);
    expect(Math.abs(inserted.inner)).toBeLessThanOrEqual(1);
    expect(Math.abs(inserted.next)).toBeLessThanOrEqual(1);
    // An image loading above the fold in that row.
    const image = await probe<Moved>("growCut", 1);
    expect(Math.abs(image.inner)).toBeLessThanOrEqual(1);
    expect(Math.abs(image.next)).toBeLessThanOrEqual(1);
    // An expansion below the cut (a turn expanding, an answer streaming): nothing moves but what
    // follows it.
    const below = await probe<Moved>("growCut", 2);
    expect(Math.abs(below.inner)).toBeLessThanOrEqual(1);
    expect(below.next).toBe(300);
    // That expansion in the frame the reader scrolls up (search centring a hit): the scroll
    // stands, and is not taken for the row growing above the view.
    const scrolled = await probe<Moved>("growCut", 3);
    expect(scrolled.scrolled).toBe(-150);
    expect(scrolled.inner).toBe(150);
    // Content inserted at the row's start in the frame the row above grows: each is made up for
    // once.
    const both = await probe<Moved>("growCut", 4);
    expect(Math.abs(both.inner)).toBeLessThanOrEqual(1);
    expect(Math.abs(both.next)).toBeLessThanOrEqual(1);
  });

  it("keeps the rows in view still while the reader scrolls through the window", async () => {
    // Rows mount above the view at their real height after each step: the frame after shows them
    // where the step left them.
    expect(await probe<number>("scrollMoves", 40)).toBe(0);
  });

  it("leaves a search hit in the middle of the view once the rows around it rendered", async () => {
    const off = await probe<number | null>("searchCentred", 60);
    expect(off).not.toBeNull();
    expect(Math.abs(off!)).toBeLessThanOrEqual(2);
  });

  it("keeps a reader who opened something near the bottom where they are when a row above grows", async () => {
    // Holding the view moves the scroll position near the bottom: that is not the reader coming
    // back down, so the log does not follow again.
    expect(await probe<{ following: boolean; moved: number }>("openedAtBottom")).toEqual({
      following: false,
      moved: 0,
    });
  });

  it("stops measuring rows discarded before they ever entered the page", async () => {
    const result = await probe<{ observed: number; detached: number }>("discarded");
    expect(result.observed).toBeGreaterThan(0);
    expect(result.detached).toBe(0);
  });

  it("reveals a turn whose row enters the page late, and drops the pin when it gives up", async () => {
    type Revealed = { text: string | null; inView: boolean; hitMounted: boolean };
    // The transcript's state is pending for 200 ms while search goes to a hit far above: the hit
    // is marked and in view, though the rows around it mount after the scroll.
    expect(await probe<Revealed>("revealHeld", 200)).toEqual({
      text: "Change 3:",
      inView: true,
      hitMounted: true,
    });
    // Pending past the reveal's wait: nothing is marked, and the turn follows the window again.
    expect(await probe<Revealed>("revealHeld", 4_000)).toEqual({
      text: null,
      inView: false,
      hitMounted: false,
    });
  });

  it("shows the scroll-to-latest arrow, whose jump is the browser's smooth scroll", async () => {
    const result = await probe<{
      width: number;
      height: number;
      bottomGap: number;
      following: boolean;
      settledMs: number;
      steps: number;
      nativeMs: number;
    }>("jump", 732);
    // A 40 px pill in a 1 px border, 40 px tall, 16 px above the log's bottom.
    expect(result).toMatchObject({ width: 42, height: 40, bottomGap: 16 });
    // The jump is `scrollTo({ behavior: "smooth" })`: it moves over several frames, lands at
    // the bottom, and the log follows again. Its time is the browser's: compared with the same
    // scroll on a plain element in the same page, as a ratio, so a loaded machine slows both.
    expect(result.steps).toBeGreaterThanOrEqual(5);
    expect(result.following).toBe(true);
    expect(result.settledMs).toBeGreaterThan(0);
    expect(result.settledMs / result.nativeMs).toBeGreaterThan(0.5);
    expect(result.settledMs / result.nativeMs).toBeLessThan(2);
  });

  it("places the rows where the list is once the empty chat's line above it left", async () => {
    const result = await probe<{ largestGap: number; fromBottom: number }>("emptyThenTurns");
    expect(result.fromBottom).toBeLessThanOrEqual(1);
    // The rows' gap (12 px) and the log's padding, not a stale empty-line height.
    expect(result.largestGap).toBeLessThan(40);
  });

  it("mounts every row of a chat that arrives in a log as tall as its content", async () => {
    // Laid out empty, the log reported no height; the window must not keep the end of the chat
    // it computed then once the log grows to hold every row and cannot scroll.
    expect(await probe("contentSized", 12)).toEqual({
      mounted: 12,
      paddingTop: "",
      scrollable: false,
    });
  });

  // Per-frame jump checks after real input (openclaw `chat-motion.e2e.test.ts` and
  // `chat-transcript-end-follow.browser.test.ts`). Each frame is read after layout and before
  // paint: between frames a row in view moves only by the reader's scroll, and while the log
  // follows, each frame that paints new content has the end in view. Chrome's `layout-shift`
  // entries are recorded too. Chrome takes them at the layout before ResizeObserver callbacks, so
  // a move the window or the follower makes up for in its callback, before paint, is an entry
  // although nothing moves on screen; such an entry must equal that frame's correction
  // (`unexplained` is empty), and it is allowed only where named below.
  it("keeps every row in view still while a real wheel scrolls up and down a 100-turn chat", async () => {
    const { motion, firstPassEnd } = await wheelThrough(false);
    expect(motion.trusted).toBe(true);
    expect(motion.wheels).toBeGreaterThanOrEqual(200);
    // About a frame a notch; fewer under load.
    expect(motion.frames).toBeGreaterThanOrEqual(100);
    expect(motion.jumps).toEqual([]);
    expect(motion.gaps).toEqual([]);
    // A row mounting above the view for the first time comes in at a height its estimate missed
    // (4 px here): one entry each, in the first pass only. Rows measured before mount at their
    // height, and a row's Markdown renders at its final height when it mounts.
    expect(motion.unexplained).toEqual([]);
    expect(motion.shifts.filter((shift) => shift.at > firstPassEnd)).toEqual([]);
    // The first pass mounts about 6 rows of about 1,000 px above the view: at most one entry each
    // (12 leaves room for overscan), each an estimate's miss of a few px.
    expect(motion.shifts.length).toBeLessThanOrEqual(12);
    for (const shift of motion.shifts) expect(Math.abs(shift.corrected)).toBeLessThanOrEqual(16);
  });

  it("keeps every row in view still while a turn streams and a real wheel scrolls", async () => {
    // Every row was in view once before the recording: no entry at all.
    const { motion } = await wheelThrough(true);
    expect(motion.trusted).toBe(true);
    expect(motion.jumps).toEqual([]);
    expect(motion.gaps).toEqual([]);
    expect(motion.shifts).toEqual([]);
  });

  it("paints the end in view each frame while it follows a streaming turn and a row above grows", async () => {
    const motion = await onPage((page) =>
      page.evaluate(() => (globalThis as unknown as MotionPage).motionProbe.follow(100), undefined),
    );
    expect(motion.followedFrames).toBe(motion.frames);
    expect(motion.gaps).toEqual([]);
    // The streaming turn shifts nothing; the row above growing 500 px is one entry, the
    // follower's correction in that frame.
    expect(motion.unexplained).toEqual([]);
    expect(motion.shifts.map((shift) => shift.corrected)).toEqual([500]);
  });
});
