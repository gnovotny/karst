import { expect, it } from "vitest";
import { asReleaseImageId } from "@karst/atlas";

import { programClientSuccessorFor } from "./fixtures/program-client-successor";

it("derives program readonly sources from its own constructor and the real application callable, without an ordinary query", async () => {
  const path = "karst-programs/demo/main.tsx";
  const issued = await programClientSuccessorFor({
    programPath: path,
    program:
      'import { query } from "@solidjs/router"; import { load } from "../../src/server"; const read = query(load, "program-only"); export function Main() { return <button onClick={() => read()}>read</button>; }',
    app: { "src/server.ts": 'export async function load() { "use server"; return "saved"; }' },
    image: asReleaseImageId(`b3:${"1".repeat(32)}`),
  });
  // The client message's binding carries the sources (the units do not: the id hashes the
  // application declaration), each naming the application callable it reads.
  const [source] = issued.binding.querySources;
  expect(issued.binding.querySources).toHaveLength(1);
  expect(source).toMatchObject({
    importingModulePath: path,
    localName: "load",
    targetModulePath: "src/server.ts",
    exportName: "load",
  });
  expect(source?.querySourceId).toMatch(/^b3:[0-9a-f]{32}$/u);
});
