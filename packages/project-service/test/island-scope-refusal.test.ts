/**
 * A top-level statement in an island file, submitted through the real authoring engine: the gate
 * refuses it with its code and repair, and the accepted head stays where it was.
 */
import { afterAll, expect, test } from "vitest";
import {
  cleanupLifecycle,
  lifecycleFixture,
  startRuntime,
  submitSource,
  waitForServed,
} from "./helpers/program-lifecycle.js";

afterAll(cleanupLifecycle, 120_000);

const EDITOR = `import { createSignal } from "solid-js";
export function Editor() {
  const [value, setValue] = createSignal("draft");
  return <button onClick={() => setValue("changed")}>{value()}</button>;
}
`;

test("the gate refuses an island file's top-level statement with KST_ISLAND_MODULE_SCOPE_UNSUPPORTED", async () => {
  const lane = await startRuntime(
    await lifecycleFixture(
      {
        "src/app.tsx": `import { Editor } from "./editor";
export default function App() { return <main id="m">server<Editor /></main>; }
`,
        "src/editor.tsx": EDITOR,
      },
      { delivery: { ssr: true }, execution: { defaultExecutor: "esm" } },
    ),
  );
  await waitForServed(lane, 0);

  const refusal = await submitSource(lane, "statement", {
    "src/editor.tsx": `(globalThis as any).x = 1;\n${EDITOR}`,
  }).then(
    () => "accepted",
    (error: Error) => error.message,
  );
  expect(refusal).toContain('"code":"KST_ISLAND_MODULE_SCOPE_UNSUPPORTED"');
  expect(refusal).toContain('"fault":"user"');
  expect(refusal).toContain('"id":"move-island-scope-code"');
  expect(refusal).toContain('"reason":"scope-side-effect"');
  expect(refusal).toContain("src/editor.tsx#<module-scope>");
  expect((await lane.runtime.status()).delivery).toMatchObject({
    kind: "served",
    acceptedHead: { seq: 0 },
  });
}, 300_000);
