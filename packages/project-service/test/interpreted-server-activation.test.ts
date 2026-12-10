/**
 * End to end on the interpreted server: a new module whose load-time work runs past the activation
 * budget, or throws, is accepted, then its delivery is held with the author's KST_SERVER_MODULE_INIT_FAILED and the
 * `fix-server-initializer` repair, not a system fault, while the previous revision keeps serving.
 * A real project runtime, real gateway reads. That module-level setup of 5,000 rows fits the
 * budget, and the Worker-level refusal, are proved in `app-host/test/shared-server-execution.test.ts`.
 */
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";
import { afterAll, expect, it } from "vitest";

import { retainedProjectPublicationFromAcceptedRevision } from "../src/publication-store.js";
import { acceptedServerArtifactOfPublishedFile } from "../src/publication-reader.js";
import {
  browserClient,
  cleanupLifecycle,
  lifecycleFixture,
  releaseHeaders,
  startRuntime,
  submitSource,
  waitForServed,
  type Lane,
  type Selector,
} from "./helpers/program-lifecycle.js";

const APP = (names: readonly string[]) => `import { query } from "@solidjs/router";
import { createMemo } from "solid-js";
${names.map((name) => `import { ${name}Size } from "./${name}";`).join("\n")}
${names.map((name) => `const ${name} = query(${name}Size, "${name}");`).join("\n")}
export default function App() {
  const value = createMemo(() => [${names.map((name) => `${name}()`).join(", ")}].join(","));
  return <main><p>{value()}</p></main>;
}
`;
const TABLE = (name: string, rows: number) => `import { GET } from "@solidjs/web/server-functions";
const TABLE = Array.from({ length: ${rows} }, (_, i) => ({ i, d: i * 2 }));
export const ${name}Size = GET(async (): Promise<number> => { "use server"; return TABLE.length; });
`;

afterAll(cleanupLifecycle, 120_000);

/** A reader of a server query's value, as published at `selector`. */
async function queryReader(lane: Lane, selector: Selector) {
  const loaded = await lane.history.loadAcceptedRevision(selector);
  if (loaded.kind !== "loaded" || loaded.material.deliveryIntent === undefined)
    throw new Error(JSON.stringify(loaded));
  const publication = await retainedProjectPublicationFromAcceptedRevision({
    loaded,
    intent: loaded.material.deliveryIntent,
  });
  const serverFile = publication.material.files.find((file) => file.role === "server-artifact")!;
  const artifact = acceptedServerArtifactOfPublishedFile(serverFile, publication.material.files);
  const { serverReferences } = decodeNativeSolidDataOperations(artifact.nativeSolidDataOperations!);
  const base = lane.runtime.browserUrl;
  const client = await browserClient(base);
  return async (exportName: string) => {
    const reference = serverReferences.find(
      (row) => row.exportName === exportName && row.transport === "query",
    )!;
    const response = await fetch(
      new URL(
        `/_server/data/${encodeURIComponent(reference.serverReferenceId)}?args=${encodeURIComponent("[]")}`,
        base,
      ),
      {
        headers: {
          origin: new URL(base).origin,
          [PROJECT_BROWSER_CLIENT_HEADER]: client.clientId,
          ...releaseHeaders(client.current),
        },
      },
    );
    const body = JSON.parse(await response.text()) as { readonly value?: unknown };
    return { status: response.status, value: body.value };
  };
}

it("a fresh start whose module initialization fails holds as the author's fault, and the previous revision serves", async () => {
  const lane = await startRuntime(
    await lifecycleFixture(
      { "src/app.tsx": APP(["small"]), "src/small.ts": TABLE("small", 5) },
      { execution: { defaultExecutor: { client: "interpreter", server: "interpreter" } } },
    ),
  );
  const read = await queryReader(lane, await waitForServed(lane, 0));
  expect(await read("smallSize")).toEqual({ status: 200, value: 5 });

  // Each step adds a server module, so delivery starts a fresh interpreter instance, which
  // initializes every module. The gate accepts both; each delivery holds with the author's repair.
  const held = async (seq: number, message: string) => {
    await expect
      .poll(async () => (await lane.runtime.status()).delivery, {
        timeout: 90_000,
        interval: 100,
      })
      .toMatchObject({
        kind: "held",
        acceptedHead: { seq },
        diagnostic: {
          code: "KST_SERVER_MODULE_INIT_FAILED",
          fault: "user",
          message: expect.stringContaining(message),
          repair: { id: "fix-server-initializer", params: { reason: "initialization-threw" } },
        },
      });
  };

  // 200,000 rows run past the 1,000,000 activation fuel.
  await submitSource(
    lane,
    "big",
    { "src/app.tsx": APP(["small", "big"]) },
    { "src/big.ts": TABLE("big", 200_000) },
  );
  await held(1, "KST_FUEL_EXHAUSTED: fuel exhausted");
  expect((await lane.runtime.status()).delivery).toMatchObject({
    diagnostic: { repair: { params: { causeCode: "KST_FUEL_EXHAUSTED" } } },
  });
  expect(await read("smallSize")).toEqual({ status: 200, value: 5 });

  // A built-in's own throw at load names the interpreter's code; its repair reaches the hold.
  await submitSource(lane, "boom", {
    "src/big.ts": `import { GET } from "@solidjs/web/server-functions";\nconst config: { n: number } = JSON.parse("{");\nexport const bigSize = GET(async (): Promise<number> => { "use server"; return config.n; });\n`,
  });
  await held(2, "JSON");
  const boom = (await lane.runtime.status()).delivery as {
    readonly diagnostic: { readonly repair: { readonly params: object } };
  };
  expect(boom.diagnostic.repair.params).toMatchObject({
    causeCode: "KST_INTERPRETED_FORM_UNSUPPORTED",
  });
  expect(await read("smallSize")).toEqual({ status: 200, value: 5 });
}, 300_000);
