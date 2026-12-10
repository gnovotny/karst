import { expect, test } from "vitest";
import { createQueryResponseMetadataV3 } from "@karst/server-operation/query";
import { encodeTransportTuple } from "@karst/server-operation";
import { uiRenderHydrationOfPlanV1, type UiRenderReadCallV1 } from "../src/server/ui-render";
import { bundleUiRenderer, compileUiProject, renderBuffered } from "./ui-render-fixture";

test("compiled live queries retain typed cache identities across concurrent server renders", async () => {
  const compiled = await compileUiProject([
    {
      path: "app/main.tsx",
      source: `
import { query } from "@solidjs/router";
import { createMemo, Loading } from "solid-js";
import { withLiveRefresh } from "karst/reactive-data";
async function readKind(value?: unknown) { "use server"; return typeof value; }
const kind = withLiveRefresh(query(readKind, "render-kind"));
function UndefinedValue() { const value = createMemo(() => kind(undefined)); return <p>{value()}</p>; }
function NullValue() { const value = createMemo(() => kind(null)); return <p>{value()}</p>; }
function DateValue() { const value = createMemo(() => kind(new Date(123))); return <p>{value()}</p>; }
function StringValue() { const value = createMemo(() => kind("1970-01-01T00:00:00.123Z")); return <p>{value()}</p>; }
export default function App() { return <main><Loading fallback={<i>wait</i>}>
  <UndefinedValue/><NullValue/><DateValue/><StringValue/>
</Loading></main>; }
`,
    },
  ]);
  const renderer = await bundleUiRenderer(compiled);
  const installation = renderer.install();
  const render = async (label: string) => {
    const reads: UiRenderReadCallV1[] = [];
    const outcome = await renderBuffered(installation, {
      url: "http://127.0.0.1:4100/",
      hydration: uiRenderHydrationOfPlanV1(compiled.plan),
      read: async (call) => {
        reads.push(call);
        const encoded = encodeTransportTuple(call.args);
        if (!encoded.ok) throw new Error("fixture arguments cannot encode");
        const value = `${label}:${call.args[0] instanceof Date ? "date" : typeof call.args[0]}`;
        const binding = `${label}-${reads.length}`;
        const metadata = createQueryResponseMetadataV3({
          queryKey: call.queryKey!,
          sourceServerReferenceId: call.serverReferenceId,
          encodedArguments: encoded.encoded,
          binding,
          head: { streamId: "render-stream", position: "1" },
          value,
          coverage: null,
        });
        if (metadata === undefined) throw new Error("fixture metadata cannot encode");
        await Promise.resolve();
        return {
          status: 200,
          headers: [
            ["content-type", "application/json"],
            ["x-server-function-format", "8"],
            ["x-karst-query-binding", binding],
            ["x-karst-query-envelope", "3"],
          ] as const,
          body: new TextEncoder().encode(JSON.stringify({ value, karstQuery: metadata })),
        };
      },
    });
    expect(outcome, JSON.stringify(outcome)).toMatchObject({
      kind: "complete",
      failedFragments: [],
      handledErrors: [],
    });
    expect(reads).toHaveLength(4);
    expect(new Set(reads.map((call) => call.queryKey)).size).toBe(4);
    if (outcome.kind !== "complete") throw new Error("render did not complete");
    for (const kind of ["undefined", "object", "date", "string"])
      expect(outcome.html).toContain(`${label}:${kind}`);
    expect(outcome.html).not.toContain(label === "first" ? "second:" : "first:");
  };
  await Promise.all([render("first"), render("second")]);
}, 60_000);
