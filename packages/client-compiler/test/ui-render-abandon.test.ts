/**
 * An abandoned streamed render stays dead: after the render deadline abandons a render whose `<Loading>`
 * section still waits on a held read, settling that read runs no further pass. Before the kernel
 * fix, the boundary's retry loop kept re-running the section under the disposed, id-less owner up to
 * its 10,000-pass budget: every pass re-ran the component, re-issued its direct server-function
 * read, and orphaned a rejecting sibling's serialized deferred as an unhandled rejection (a worker
 * crash in the product). A live render must not leak that rejection either.
 */
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createQueryResponseMetadataV3 } from "@karst/server-operation/query";
import { encodeTransportTuple } from "@karst/server-operation";
import {
  uiRenderHydrationOfPlanV1,
  type UiRenderReadCallV1,
  type UiRenderReadResultV1,
} from "../src/server/ui-render";
import {
  bundleUiRenderer,
  compileUiProject,
  renderBuffered,
  renderNativeControl,
} from "./ui-render-fixture";

const ORIGIN = "http://127.0.0.1:4100";
const turn = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function envelope(
  payload: unknown,
  headers: readonly (readonly [string, string])[] = [],
): UiRenderReadResultV1 {
  return {
    status: 200,
    headers: [
      ["content-type", "application/json"],
      ["x-server-function-format", "8"],
      ["cache-control", "no-store"],
      ...headers,
    ],
    body: new TextEncoder().encode(JSON.stringify(payload)),
  };
}

function querySnapshot(
  call: UiRenderReadCallV1,
  value: unknown,
  binding: string,
): UiRenderReadResultV1 {
  const encoded = encodeTransportTuple(call.args);
  if (!encoded.ok) throw new Error("query arguments did not encode");
  const metadata = createQueryResponseMetadataV3({
    queryKey: call.queryKey!,
    sourceServerReferenceId: call.serverReferenceId,
    encodedArguments: encoded.encoded,
    binding,
    head: { streamId: "stream:s3", position: "7" },
    value,
    coverage: null,
  });
  return envelope({ value, karstQuery: metadata }, [
    ["x-karst-query-binding", binding],
    ["x-karst-query-envelope", "3"],
  ]);
}

/** `Section` reads the held query `first`; `sibling` is the rest of its body. */
function page(sibling: { readonly body: string; readonly hole: string }): string {
  return `import { query } from "@solidjs/router";
import { Loading, createMemo } from "solid-js";
async function loadFirst(name: string) { "use server"; return "FIRST " + name; }
const first = query(loadFirst, "first");
async function direct(n: number) { "use server"; return n + 1; }
export function Section() {
  const g = globalThis as { __sectionRuns?: number };
  g.__sectionRuns = (g.__sectionRuns ?? 0) + 1;
  ${sibling.body}
  const held = createMemo(() => first("a"));
  const value = held();
  return <p>{value}{${sibling.hole}}</p>;
}
export default function App() { return <main><h1>SHELL</h1><Loading fallback={<i>w</i>}><Section /></Loading></main>; }`;
}

const REJECTING = {
  body: `const rejecting = createMemo(async () => { await new Promise((r) => setTimeout(r, 5)); throw new Error("authored"); });`,
  hole: "rejecting()",
};
const DIRECT = { body: `const called = createMemo(async () => direct(1));`, hole: "called()" };

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown): void => {
  unhandled.push(reason);
};
beforeEach(() => {
  unhandled.length = 0;
  delete (globalThis as { __sectionRuns?: number }).__sectionRuns;
  process.on("unhandledRejection", onUnhandled);
});
afterEach(() => {
  process.off("unhandledRejection", onUnhandled);
});

const sectionRuns = (): number => (globalThis as { __sectionRuns?: number }).__sectionRuns ?? 0;

/** One compile and bundle per page in this file; each case installs its own renderer. */
const builtPages = new Map<string, ReturnType<typeof buildPage>>();
async function buildPage(source: string) {
  const compiled = await compileUiProject([{ path: "app/main.tsx", source }]);
  return { compiled, renderer: await bundleUiRenderer(compiled) };
}

async function start(
  sibling: { readonly body: string; readonly hole: string },
  deadline: AbortSignal | undefined,
) {
  const source = page(sibling);
  let built = builtPages.get(source);
  if (built === undefined) {
    built = buildPage(source);
    builtPages.set(source, built);
  }
  const { compiled, renderer } = await built;
  const installation = renderer.install();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const counts = { reads: 0 };
  const writes: { part: "shell" | "chunk"; html: string }[] = [];
  const rendering = renderBuffered(
    installation,
    {
      url: `${ORIGIN}/`,
      hydration: uiRenderHydrationOfPlanV1(compiled.plan),
      ...(deadline === undefined ? {} : { deadline }),
      read: async (call) => {
        counts.reads += 1;
        if (call.queryKey === undefined) return envelope(2);
        await held;
        return querySnapshot(call, "FIRST a", "binding-first");
      },
    },
    writes,
  );
  // The shell is out and the section waits on the held read.
  await turn(300);
  return { rendering, release, counts, writes };
}

describe("abandoned render", () => {
  test.each([
    "discovery",
    "template hole",
    "template hole with sibling",
    "same-id pending",
    "same-id synchronous",
    "template hole deferStream",
    "same-id pending deferStream",
    "same-id discovery deferStream",
    "template hole Reveal",
    "template hole cached accessor",
  ] as const)(
    "an enclosing %s retry preserves fragment completion without the deadline (#969)",
    async (phase) => {
      const hole = phase.startsWith("template hole");
      const sibling = phase === "template hole with sibling";
      const deferStream = phase.endsWith("deferStream");
      const rediscovery = phase === "same-id discovery deferStream";
      const reveal = phase === "template hole Reveal";
      const cached = phase === "template hole cached accessor";
      const source = `import { Loading, Reveal, createMemo } from "solid-js";
export function Inner() {
  if ((globalThis as any).__innerSync) return <p>SYNC</p>;
  const held = createMemo(() => (globalThis as any).__innerGate, { deferStream: ${deferStream} });
  ${rediscovery ? "if ((globalThis as any).__extraRead) { const second = createMemo(() => (globalThis as any).__extraGate); second(); }" : ""}
  return <p>{held()}</p>;
}
export function Sibling() { const held = createMemo(() => (globalThis as any).__siblingGate); return <p>{held()}</p>; }
export function Section() {
  const g = globalThis as any;
  g.__sectionRuns = (g.__sectionRuns ?? 0) + 1;
  const held = createMemo(() => g.__outerGate);
  ${cached ? "let cachedChild: any;" : ""}
  ${sibling ? "const sibling = <Loading fallback={<i>SIBLING WAITING</i>}><Sibling /></Loading>;" : ""}
  ${reveal ? 'return <Reveal order="forwards">{() => {' : hole ? "return () => {" : ""}
  const child = ${cached ? "cachedChild ??=" : ""} g.__omitInner ? <p>REPLACEMENT</p>
    : <Loading fallback={<i>INNER WAITING</i>}><Inner /></Loading>;
  g.__entered();
  held();
  return ${sibling ? "[sibling, child]" : "child"};
  ${reveal ? "}}</Reveal>;" : hole ? "};" : ""}
}
export default function App() { return <main><h1>SHELL</h1><Loading fallback={<i>OUTER WAITING</i>}><Section /></Loading></main>; }`;
      const globals = globalThis as typeof globalThis & {
        __outerGate?: Promise<string>;
        __innerGate?: Promise<string>;
        __siblingGate?: Promise<string>;
        __innerSync?: boolean;
        __extraGate?: Promise<string>;
        __extraRead?: boolean;
        __omitInner?: boolean;
        __entered?: () => void;
      };
      let release!: (value: string) => void;
      globals.__outerGate = new Promise<string>((resolve) => {
        release = resolve;
      });
      let releaseInner!: (value: string) => void;
      globals.__innerGate = new Promise<string>((resolve) => {
        releaseInner = resolve;
      });
      let releaseSibling!: (value: string) => void;
      globals.__siblingGate = new Promise<string>((resolve) => {
        releaseSibling = resolve;
      });
      let releaseExtra!: (value: string) => void;
      globals.__extraGate = new Promise<string>((resolve) => {
        releaseExtra = resolve;
      });
      let entered!: () => void;
      const discovery = new Promise<void>((resolve) => {
        entered = resolve;
      });
      globals.__entered = entered;
      const deadline = new AbortController();
      let shellCompleted = false;
      const rendering = renderNativeControl(source, "", deadline.signal, () => {
        shellCompleted = true;
      });
      try {
        await Promise.race([
          discovery,
          rendering.then(() => {
            throw new Error("render ended before discovery");
          }),
        ]);
        if (deferStream) {
          await turn(20);
          expect(shellCompleted).toBe(false);
        }
        globals.__omitInner = !phase.startsWith("same-id") && !cached;
        globals.__innerSync = phase === "same-id synchronous";
        globals.__extraRead = rediscovery;
        release("ready");
        if (sibling || phase.startsWith("same-id pending") || rediscovery || cached) {
          let completed = false;
          void rendering.then(() => {
            completed = true;
          });
          await turn(20);
          expect(completed).toBe(false);
          if (deferStream) expect(shellCompleted).toBe(false);
          if (rediscovery) {
            releaseExtra("second ready");
            await turn(20);
            expect(shellCompleted).toBe(false);
            expect(completed).toBe(false);
          }
          if (sibling) releaseSibling("SIBLING READY");
          else releaseInner("INNER READY");
        }
        // This probe distinguishes completion from waiting on an unresolved source;
        // the production request deadline is never fired to obtain the result.
        const result = await Promise.race([rendering, turn(1000).then(() => undefined)]);
        expect(result).toBeDefined();
        expect(result!.html).toContain(
          phase.startsWith("same-id pending") || rediscovery || cached
            ? "INNER READY"
            : phase === "same-id synchronous"
              ? "SYNC"
              : "REPLACEMENT",
        );
        if (!phase.startsWith("same-id") && !cached)
          expect(result!.html).not.toContain("INNER WAITING");
        if (sibling) expect(result!.html).toContain("SIBLING READY");
        expect(result!.errors).toEqual([]);
        expect(sectionRuns()).toBe(hole ? 1 : 2);
        releaseInner("OBSOLETE");
        await turn(10);
        expect(unhandled).toEqual([]);
      } finally {
        deadline.abort();
        await rendering;
        delete globals.__outerGate;
        delete globals.__innerGate;
        delete globals.__siblingGate;
        delete globals.__extraGate;
        delete globals.__extraRead;
        delete globals.__innerSync;
        delete globals.__omitInner;
        delete globals.__entered;
      }
    },
    60_000,
  );

  for (const [name, sibling] of [
    ["a rejecting sibling", REJECTING],
    ["a direct server-function call", DIRECT],
  ] as const) {
    test(`render deadline, then the held read settles: no further pass (${name})`, async () => {
      const deadline = new AbortController();
      const { rendering, release, counts, writes } = await start(sibling, deadline.signal);
      deadline.abort();
      const outcome = await rendering;
      expect(outcome.kind).toBe("deadline");
      await turn(50);
      const runs = sectionRuns();
      const reads = counts.reads;
      const written = writes.length;
      expect(runs).toBeGreaterThan(0);
      release();
      await turn(1000);
      expect(sectionRuns()).toBe(runs);
      expect(counts.reads).toBe(reads);
      expect(writes.length).toBe(written);
      expect(unhandled).toEqual([]);
    }, 60_000);
  }

  test("a live render with a rejecting sibling leaks no unhandled rejection", async () => {
    const { rendering, release } = await start(REJECTING, undefined);
    release();
    const outcome = await rendering;
    expect(outcome.kind).toBe("complete");
    await turn(200);
    expect(unhandled).toEqual([]);
  }, 60_000);
});
