import { expect, test } from "vitest";
import { deriveColdProjectFacts } from "../src/project-revision-preparer.js";
import { serverOperationClaimOwnerMatchesColdFactsV1 } from "../src/server-operation-artifact.js";
import { context, serverOwnerForSource } from "./project-preparation-fixture.js";

test.each([
  'export function App(){return <button onClick={() => (async () => {"use server";return 1;})()}>Run</button>;}',
  'export function App(){const load = async () => {"use server";return 1;};return <button onClick={() => load()}>Run</button>;}',
])("inline server owners match their complete source facts: %s", async (source) => {
  const modules = [{ path: "app/main.tsx", source }];
  const cold = (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: {
          revision: 1,
          files: modules.map((file) => ({
            path: file.path,
            kind: "module" as const,
            bytes: new TextEncoder().encode(file.source),
          })),
        },
        assets: { revision: 1, assets: [] },
        derivationContext: context(),
      },
      new AbortController().signal,
    )
  ).facts;
  const owner = await serverOwnerForSource(modules);
  expect(owner.sourcePaths).toEqual(["app/main.tsx"]);
  expect(serverOperationClaimOwnerMatchesColdFactsV1(owner, cold)).toBe(true);
  const changed = await serverOwnerForSource([
    { ...modules[0]!, source: source.replace("return 1", "return 2") },
  ]);
  expect(serverOperationClaimOwnerMatchesColdFactsV1(changed, cold)).toBe(false);
});
