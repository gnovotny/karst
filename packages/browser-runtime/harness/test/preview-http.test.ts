import { expect, it } from "vitest";

import { previewRequestHeaders } from "../../src/preview-http.js";

it("forwards only a same-origin Fetch referrer and derives missing POST Origin from the client", async () => {
  const url = new URL("http://127.0.0.1:37165/submit");
  const request = {
    method: "POST",
    headers: new Headers(),
    referrer: "http://127.0.0.1:37165/page",
  };
  const same = await previewRequestHeaders(request, url, "same", async () => ({
    url: "http://127.0.0.1:37165/page",
  }));
  expect(same).toContainEqual(["origin", "http://127.0.0.1:37165"]);
  expect(same).toContainEqual(["referer", "http://127.0.0.1:37165/page"]);
  const cross = await previewRequestHeaders(request, url, "cross", async () => ({
    url: "http://127.0.0.1:38000/page",
  }));
  expect(cross.some(([name]) => name === "origin")).toBe(false);
  const foreign = await previewRequestHeaders(
    { ...request, referrer: "http://127.0.0.1:38000/page" },
    url,
    "same",
    async () => ({ url: "http://127.0.0.1:37165/page" }),
  );
  expect(foreign.some(([name]) => name === "referer")).toBe(false);
  for (const referrer of ["", "about:client", "not a URL"]) {
    const missing = await previewRequestHeaders(
      { ...request, referrer },
      url,
      "same",
      async () => ({ url: "http://127.0.0.1:37165/page" }),
    );
    expect(missing.some(([name]) => name === "referer")).toBe(false);
  }
  const explicit = await previewRequestHeaders(
    { method: "POST", headers: new Headers({ origin: "http://foreign.example" }) },
    url,
    "same",
    async () => ({ url: "http://127.0.0.1:37165/page" }),
  );
  expect(explicit).toContainEqual(["origin", "http://foreign.example"]);
  const alreadyPresent = await previewRequestHeaders(
    {
      method: "POST",
      headers: new Headers({ referer: "http://127.0.0.1:37165/existing" }),
      referrer: "http://127.0.0.1:37165/page",
    },
    url,
    "same",
    async () => null,
  );
  expect(alreadyPresent.filter(([name]) => name === "referer")).toEqual([
    ["referer", "http://127.0.0.1:37165/existing"],
  ]);
});
