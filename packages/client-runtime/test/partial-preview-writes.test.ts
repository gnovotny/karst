// @vitest-environment node
/**
 * The page's fetch wrapper while a partial preview is shown. Node's own `Request` runs here: the
 * jsdom environment's wraps it and drops an init's prototype getters, which a browser reads.
 */
import { expect, it } from "vitest";
import { PARTIAL_PREVIEW_HEADER } from "@karst/server-operation";
import {
  blockPartialPreviewInteraction,
  markPartialPreviewWritesV1,
} from "../src/partial-preview-interaction";

it("marks the page's own same-origin writes, and only those, while it shows a partial preview", async () => {
  // Relative addresses resolve against the document's base URL, as fetch resolves them.
  const document = { baseURI: "https://app.test/app/" } as Document;
  const sent: {
    method: string;
    url: string;
    marked: string | null;
    body: string;
    own: string | null;
  }[] = [];
  const view = {
    document,
    location: { href: "https://app.test/page", origin: "https://app.test" },
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(String(input), init);
      sent.push({
        method: request.method,
        url: request.url,
        marked: request.headers.get(PARTIAL_PREVIEW_HEADER),
        body: request.body === null ? "" : await request.text(),
        own: request.headers.get("x-own"),
      });
      return new Response(null);
    },
  } as unknown as Window;
  markPartialPreviewWritesV1(view);
  const write = { method: "POST", headers: { "x-own": "1" }, body: "b" };
  await view.fetch("https://app.test/api/todos", write);
  const release = blockPartialPreviewInteraction(document);
  try {
    await view.fetch("api/todos", write);
    await view.fetch(new Request("https://app.test/api/todos", { method: "DELETE" }));
    await view.fetch("api/todos");
    await view.fetch("https://other.test/api", write);
    // An init that is itself a Request keeps its method, body and headers.
    await view.fetch(
      "https://app.test/api/todos",
      new Request("https://app.test/other", {
        method: "POST",
        body: "as-init",
        headers: { "x-own": "2" },
      }),
    );
    // A base on another origin makes a relative address cross-origin.
    (document as { baseURI: string }).baseURI = "https://cdn.test/";
    await view.fetch("api/todos", write);
  } finally {
    release();
  }
  await view.fetch("https://app.test/api/todos", write);
  expect(sent).toEqual([
    { method: "POST", url: "https://app.test/api/todos", marked: null, body: "b", own: "1" },
    { method: "POST", url: "https://app.test/app/api/todos", marked: "1", body: "b", own: "1" },
    { method: "DELETE", url: "https://app.test/api/todos", marked: "1", body: "", own: null },
    { method: "GET", url: "https://app.test/app/api/todos", marked: null, body: "", own: null },
    { method: "POST", url: "https://other.test/api", marked: null, body: "b", own: "1" },
    { method: "POST", url: "https://app.test/api/todos", marked: "1", body: "as-init", own: "2" },
    { method: "POST", url: "https://cdn.test/api/todos", marked: null, body: "b", own: "1" },
    { method: "POST", url: "https://app.test/api/todos", marked: null, body: "b", own: "1" },
  ]);
});
