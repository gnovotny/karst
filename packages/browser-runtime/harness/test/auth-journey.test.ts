// Project auth in the browser runtime, in Chrome on the browser image: password sign-in through the
// preview forwarder's cookie jar, over the account store on OPFS. One harness, two service process
// runs around a reload of the page that holds the jar:
// - the admin link and both sign-ups set their session through the jar, and the frame never sees it;
// - after the reload the jar's stored cookie still signs the account in;
// - a role change reaches that same session's next read.
import { expect, it } from "vitest";

import { ensureImage } from "../../src/image.js";
import { harnessStarterConfiguration, openHarness } from "../src/harness.js";
import { expected113 } from "./expected-headers.js";
import { EMPTY_STARTER_PAGE } from "./starter-page.js";

const PASSWORD = "correct horse battery staple";
const ADMIN = "admin@example.test";
const MEMBER = "member@example.test";

interface Answer {
  readonly status: number;
  readonly body: string;
}

it("signs up, stays signed in across a reload, and reads a role change on the next read", async () => {
  const image = await ensureImage();
  const configuration = await harnessStarterConfiguration(image);
  const harness = await openHarness({ expected: expected113, image: true });
  const page = harness.page;
  const edit = <T>(input: unknown) => harness.run<T>("phase-c-c4-edit.js", input);
  const preview = () => page.frameLocator("#sandbox").frameLocator("#karst-c4-preview");
  const workspaceFiles = {
    "karst.config.json": `${JSON.stringify(
      { ...configuration, auth: { enabled: true, signup: "open" } },
      null,
      2,
    )}\n`,
  };
  const seen: string[] = [];
  const start = async () => {
    const sandbox = await (await page.waitForSelector("iframe#sandbox")).contentFrame();
    if (sandbox === null) throw new Error("the sandbox frame is unavailable");
    await sandbox.waitForSelector("html[data-discovery-ready=true]", { state: "attached" });
    await edit({
      action: "start",
      imageVersion: image.boot.version,
      previewOrigin: harness.origins.preview,
      workspaceFiles,
    });
    await preview().locator(EMPTY_STARTER_PAGE).waitFor({ timeout: 180_000 });
    return sandbox;
  };
  /** One request from the app's frame, through the preview Service Worker and the page's jar. */
  const call = (path: string, body?: unknown): Promise<Answer> =>
    preview()
      .locator("body")
      .evaluate(
        async (_, [path, body]) => {
          const response = await fetch(path as string, {
            redirect: "manual",
            ...(body === undefined
              ? {}
              : {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify(body),
                }),
          });
          return { status: response.status, body: await response.text() };
        },
        [path, body] as const,
      );
  const accounts = (command: Record<string, unknown>) =>
    call("/__karst/accounts/commands", command);
  const signIn = async (email: string) =>
    expect((await call("/__karst/auth/sign-in/email", { email, password: PASSWORD })).status).toBe(
      200,
    );
  const sessionEmail = async () =>
    (
      JSON.parse((await call("/__karst/auth/get-session")).body) as {
        user?: { email: string };
      } | null
    )?.user?.email;
  let started = false;
  try {
    const sandbox = await start();
    started = true;
    // The admin link is the terminal's; its invite cookie and the session go to the jar.
    const adminLine = () => seen.find((line) => line.startsWith("admin link: "));
    await expect
      .poll(
        async () => {
          const { lines } = await edit<{ lines: { line: string }[] }>({ action: "lines" });
          seen.push(...lines.map((entry) => entry.line));
          return adminLine() !== undefined;
        },
        { timeout: 60_000, interval: 500 },
      )
      .toBe(true);
    const link = new URL(adminLine()!.slice("admin link: ".length));
    expect((await call(`${link.pathname}${link.search}`)).status).toBe(0);
    const signUp = (email: string) =>
      call("/__karst/auth/sign-up/email", { email, password: PASSWORD, name: email });
    expect((await signUp(ADMIN)).status).toBe(200);
    expect(await sessionEmail()).toBe(ADMIN);
    // Open sign-up replaces the jar's session with the member's, who has no role.
    expect((await signUp(MEMBER)).status).toBe(200);
    expect(await sessionEmail()).toBe(MEMBER);
    expect((await accounts({ kind: "status" })).status).toBe(403);
    // The jar's cookies are HttpOnly to the frame: none is in its document.
    expect(
      await preview()
        .locator("body")
        .evaluate(() => document.cookie),
    ).not.toContain("session_token");

    await signIn(ADMIN);
    const status = JSON.parse((await accounts({ kind: "status" })).body) as {
      accounts: { id: string; email: string }[];
    };
    const member = status.accounts.find((account) => account.email === MEMBER)!;
    expect((await accounts({ kind: "set-role", userId: member.id, role: "admin" })).status).toBe(
      200,
    );
    await signIn(MEMBER);
    expect((await accounts({ kind: "status" })).status).toBe(200);

    // The page that holds the jar reloads: a new jar reads its stored cookies, and the store
    // reopens from OPFS.
    expect(await edit({ action: "stop" })).toEqual({ stopped: true });
    started = false;
    await sandbox.goto(sandbox.url());
    await start();
    started = true;
    expect(await sessionEmail()).toBe(MEMBER);
    expect((await accounts({ kind: "status" })).status).toBe(200);

    // The member gives up the admin role; the same session's next read has no role.
    expect((await accounts({ kind: "set-role", userId: member.id, role: null })).status).toBe(200);
    expect(await sessionEmail()).toBe(MEMBER);
    expect((await accounts({ kind: "status" })).status).toBe(403);
  } catch (error) {
    console.error(
      "AUTH_JOURNEY_FAILURE",
      JSON.stringify({
        error: error instanceof Error ? error.stack : String(error),
        serviceLines: seen.slice(-60),
        log: harness.log.slice(-40),
      }),
    );
    throw error;
  } finally {
    if (started) await edit({ action: "stop" }).catch(() => undefined);
    await harness.close();
  }
}, 900_000);
