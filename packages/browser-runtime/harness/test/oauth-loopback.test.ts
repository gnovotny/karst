// A local karstbox's loopback OAuth callback (`harness/src/oauth-loopback.ts`): a sign-in's
// return to 127.0.0.1 or localhost is redirected to karstbox's return page, carrying the
// address the tab asked for; nothing else is.
import { request } from "node:http";
import { afterEach, describe, expect, it } from "vitest";

import { startOAuthLoopback, type OAuthLoopback } from "../src/oauth-loopback.js";

let loopback: OAuthLoopback | undefined;
afterEach(async () => {
  await loopback?.close();
  loopback = undefined;
});

/** One request to the listener with `host` as the Host header; its status and Location. */
function get(
  path: string,
  host: string,
  method = "GET",
): Promise<{ status: number; location?: string }> {
  return new Promise((resolve, reject) => {
    const port = new URL(loopback!.origin).port;
    const sent = request(
      { host: "127.0.0.1", port, path, method, headers: { host } },
      (response) => {
        response.resume();
        resolve({
          status: response.statusCode!,
          ...(response.headers.location ? { location: response.headers.location } : {}),
        });
      },
    );
    sent.on("error", reject).end();
  });
}

describe("OAuth loopback", () => {
  it("redirects a callback to the return page with the address the tab asked for", async () => {
    loopback = await startOAuthLoopback({
      port: 0,
      returnPage: (callback) => `http://127.0.0.1:4173/return?${new URLSearchParams({ callback })}`,
    });
    const port = new URL(loopback.origin).port;
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`]) {
      const answer = await get("/auth/callback?code=c1&state=s1", host);
      expect(answer.status).toBe(302);
      expect(new URL(answer.location!).searchParams.get("callback")).toBe(
        `http://${host}/auth/callback?code=c1&state=s1`,
      );
    }
    expect((await get("/auth/callback?error=access_denied", `127.0.0.1:${port}`)).status).toBe(302);
  });

  it("answers 404 to anything that is not a callback", async () => {
    loopback = await startOAuthLoopback({
      port: 0,
      returnPage: () => "http://127.0.0.1:4173/return",
    });
    const port = new URL(loopback.origin).port;
    expect(await get("/auth/callback?state=s1", `127.0.0.1:${port}`)).toEqual({ status: 404 });
    expect(await get("/auth/callback?code=c1", `127.0.0.1:${port}`, "POST")).toEqual({
      status: 404,
    });
    // A rebinding page names another host; the listener does not answer it.
    expect(await get("/auth/callback?code=c1", `evil.example:${port}`)).toEqual({ status: 404 });
  });

  it("refuses to start when the port is taken", async () => {
    loopback = await startOAuthLoopback({ port: 0, returnPage: () => "" });
    await expect(
      startOAuthLoopback({ port: Number(new URL(loopback.origin).port), returnPage: () => "" }),
    ).rejects.toMatchObject({ code: "EADDRINUSE" });
  });
});
