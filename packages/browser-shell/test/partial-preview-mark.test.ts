/**
 * The transport marks the page's POSTs (server functions, program calls) while the document shows
 * a partial preview; the gateway and the host refuse the writes among them. It also marks them as
 * the agent's while an app request runs on the page; the journal records that requester.
 */
import { blockPartialPreviewInteraction } from "@karst/client-runtime/partial-preview-interaction";
import { PARTIAL_PREVIEW_HEADER, REQUESTER_HEADER } from "@karst/server-operation";
import { afterEach, expect, it } from "vitest";

import { PROJECT_BROWSER_PATHS_V1 } from "../src/project-browser-protocol";
import { createProjectBrowserTransport } from "../src/project-browser-transport";

const host = globalThis as { document?: Document };
afterEach(() => {
  delete host.document;
});

function transportSending(header: string, sent: (string | null)[]) {
  return createProjectBrowserTransport({
    bootstrap: {
      revision: 2,
      browserOrigin: "http://127.0.0.1:4987",
      browserClientId: `pbc1_${"a".repeat(32)}`,
      paths: PROJECT_BROWSER_PATHS_V1,
      bounds: {
        sseMaxEventBytes: 10_000,
        sseMaxFieldBytes: 10_000,
        immutableCacheEntries: 1,
        immutableCacheBytes: 10_000,
        immutableAssetBytes: 10_000,
      },
    },
    fetch: (async (_url: URL, init: RequestInit) => {
      sent.push(new Headers(init.headers).get(header));
      return new Response(null, { status: 204 });
    }) as unknown as typeof globalThis.fetch,
  });
}

it("marks a POST only while a partial lease is held, never a cover lease's", async () => {
  // The transport reads the page's own document; no fence setting is needed for the mark.
  const document = {} as Document;
  host.document = document;
  const sent: (string | null)[] = [];
  const transport = transportSending(PARTIAL_PREVIEW_HEADER, sent);
  const post = () => transport.postPageEvents!([{ kind: "document", address: "/" }], 0);
  await post();
  const cover = blockPartialPreviewInteraction(document, undefined, "cover");
  await post();
  const partial = blockPartialPreviewInteraction(document);
  await post();
  partial();
  await post();
  cover();
  expect(sent).toEqual([null, null, "1", null]);
});

it("marks a POST as the agent's only while an app request acts on the page", async () => {
  host.document = {} as Document;
  const sent: (string | null)[] = [];
  const transport = transportSending(REQUESTER_HEADER, sent);
  const post = () => transport.postPageEvents!([{ kind: "document", address: "/" }], 0);
  await post();
  transport.acting!(true);
  await post();
  transport.acting!(false);
  await post();
  expect(sent).toEqual([null, "agent", null]);
});
