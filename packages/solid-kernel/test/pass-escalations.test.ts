/** @vitest-environment node */
// Karst fork (README "Recorded change set", server signals.ts `passEscalations` row). Since 2.0.5
// (#4287) a `<Loading>` that fails before the shell is handed to the sink escalates to the nearest
// enclosing server error boundary: one the Loading is all the content of answers the outcome
// question with its fallback, any other draws its fallback in the held shell. The server
// `createErrorBoundary(fn, fallback, { passEscalations: true })` meets only errors of its own pull
// and hands both questions to the boundary above, so a failure the boundary did not pull ends as
// it would without it. Off by default: upstream's behavior.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMemo, createRoot } from "../solid/src/server/index.js";
import { Loading } from "../solid/src/server/flow.js";
import { ssrHandleError } from "../solid/src/server/hydration.js";
import { sharedConfig } from "../solid/src/server/shared.js";
import { createErrorBoundary } from "../solid/src/server/signals.js";

type Template = { t: string[]; h: Function[]; p: Promise<unknown>[] };

/** The renderer's node resolution, reduced to strings, arrays, templates and function holes. */
function resolveNode(node: unknown, result: Template = { t: [""], h: [], p: [] }): Template {
  if (typeof node === "string" || typeof node === "number")
    result.t[result.t.length - 1] += String(node);
  else if (Array.isArray(node)) for (const child of node) resolveNode(child, result);
  else if (node !== null && typeof node === "object" && "t" in node) {
    const template = node as Template;
    if (!template.h) result.t[result.t.length - 1] += String(template.t);
    else {
      result.t[result.t.length - 1] += template.t[0];
      result.t.push(...template.t.slice(1));
      result.h.push(...template.h);
      result.p.push(...template.p);
    }
  } else if (typeof node === "function") {
    try {
      resolveNode((node as () => unknown)(), result);
    } catch (error) {
      const pending = ssrHandleError(error);
      if (!pending) throw error;
      result.h.push(node as Function);
      result.p.push(pending);
      result.t.push("");
    }
  }
  return result;
}

function ssr(t: string[], ...holes: unknown[]): Template {
  const result: Template = { t: [""], h: [], p: [] };
  holes.forEach((hole, i) => {
    result.t[result.t.length - 1] += t[i];
    resolveNode(hole, result);
  });
  result.t[result.t.length - 1] += t[t.length - 1];
  return result;
}

/**
 * A streaming render's context whose shell the renderer still holds (`flushed()` false,
 * `shell.open`), as `renderToStream` sets it before the shell goes to the sink.
 */
function heldShellContext() {
  const settles: { value?: string; error?: unknown }[] = [];
  const regions: string[] = [];
  let contained = 0;
  const context = {
    async: true,
    noHydrate: false,
    assets: [],
    escape: (value: unknown) => value,
    resolve: resolveNode,
    ssr,
    serialize() {},
    replace() {},
    block() {},
    flushed: () => false,
    contained: () => void contained++,
    shell: {
      open: true,
      get contained() {
        return contained;
      },
      has: () => true,
      region: (_from: string, to: string) => void regions.push(to),
      drop() {},
    },
    // As the renderer's: the first settlement wins, a later one changes nothing.
    registerFragment() {
      let settled = false;
      return (value?: string, error?: unknown) => {
        if (!settled) settles.push({ value, error });
        settled = true;
        return false;
      };
    },
  };
  return { context, settles, regions };
}

function deferred() {
  let reject!: (error: unknown) => void;
  const promise = new Promise<string>((_, rej) => (reject = rej));
  return { promise, reject };
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

type Boundary = "none" | "stock" | "passEscalations";

/**
 * Renders `content` (given a failing `<Loading>` to create) under `boundary`, fails the Loading's read
 * before the shell leaves, and answers what the render did with the failure.
 */
async function failBeforeShell(
  boundary: Boundary,
  content: (loading: () => unknown) => unknown,
) {
  const { context, settles, regions } = heldShellContext();
  sharedConfig.context = context as never;
  const read = deferred();
  let fallbackCalls = 0;
  let output: unknown;
  createRoot(
    () => {
      const loading = () =>
        Loading({
          fallback: "wait",
          get children() {
            const value = createMemo(() => read.promise);
            return ssr(["<p>", "</p>"], () => value()) as never;
          },
        });
      const body = () => content(loading);
      const fallback = () => {
        fallbackCalls++;
        return "<b>failed</b>";
      };
      output =
        boundary === "none"
          ? body()
          : boundary === "stock"
            ? createErrorBoundary(body, fallback)
            : createErrorBoundary(body, fallback, { passEscalations: true });
    },
    { id: "t" },
  );
  resolveNode(output);
  const error = new Error("section failed");
  read.reject(error);
  await tick();
  return {
    fallbackCalls,
    regions,
    settles: settles.map((settle) => ({ value: settle.value, failed: settle.error === error })),
  };
}

const shapes = {
  "the Loading is all of the boundary's content": (loading: () => unknown) => loading(),
  "the Loading sits deeper in the boundary's content": (loading: () => unknown) =>
    ssr(["<section><h1>title</h1>", "</section>"], loading()),
};

describe("server error boundary passEscalations", () => {
  let saved: typeof sharedConfig.context;
  beforeEach(() => {
    saved = sharedConfig.context;
  });
  afterEach(() => {
    sharedConfig.context = saved;
  });

  for (const [name, content] of Object.entries(shapes)) {
    it(`${name}: off, the boundary meets a Loading failing before the shell (upstream); on, it ends as without the boundary`, async () => {
      const without = await failBeforeShell("none", content);
      expect(without).toEqual({
        fallbackCalls: 0,
        regions: [],
        settles: [{ value: undefined, failed: true }],
      });

      const stock = await failBeforeShell("stock", content);
      expect(stock.fallbackCalls).toBe(1);
      expect([
        ...stock.regions,
        ...stock.settles.flatMap((settle) => settle.value ?? []),
      ]).toEqual(["<b>failed</b>"]);

      expect(await failBeforeShell("passEscalations", content)).toEqual(without);
    });
  }

  it("on, an error of the boundary's own pull still draws its fallback", () => {
    const { context } = heldShellContext();
    sharedConfig.context = context as never;
    let output: unknown;
    createRoot(
      () => {
        output = createErrorBoundary(
          () => {
            throw new Error("render failed");
          },
          (error) => `<b>${(error() as Error).message}</b>`,
          { passEscalations: true },
        );
      },
      { id: "t" },
    );
    expect(resolveNode(output).t).toEqual(["<b>render failed</b>"]);
  });
});
