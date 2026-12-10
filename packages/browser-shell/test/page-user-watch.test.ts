// How an open page learns the cookie's user changed: a response's tag against the last it knew.
import { describe, expect, it, vi } from "vitest";
import { mayChangePageUser, watchPageUser } from "../src/page-user-watch";
import {
  PROJECT_SIGNED_OUT_USER_TAG,
  PROJECT_USER_TAG_HEADER,
  PROJECT_USER_TAG_PATH,
} from "../src/project-bootstrap-protocol";
import { PROJECT_BROWSER_PATHS_V1 } from "../src/project-browser-protocol";
import { createProjectBrowserTransport } from "../src/project-browser-transport";

const ORIGIN = "http://127.0.0.1:4987";
const tagged = (tag: string | undefined) =>
  new Response(null, {
    status: 204,
    headers: tag === undefined ? {} : { [PROJECT_USER_TAG_HEADER]: tag },
  });

function page(userTag: string | undefined, fetch: (path: string) => Promise<Response>) {
  const onPageUserChanged = vi.fn();
  const onPageUserPresent = vi.fn();
  const requested: string[] = [];
  const transport = createProjectBrowserTransport({
    bootstrap: {
      revision: 2,
      browserOrigin: ORIGIN,
      browserClientId: `pbc1_${"a".repeat(32)}`,
      paths: PROJECT_BROWSER_PATHS_V1,
      bounds: {
        sseMaxEventBytes: 10_000,
        sseMaxFieldBytes: 10_000,
        immutableCacheEntries: 1,
        immutableCacheBytes: 10_000,
        immutableAssetBytes: 10_000,
      },
      ...(userTag === undefined ? {} : { userTag }),
    },
    fetch: (async (url: URL) => {
      requested.push(url.pathname);
      return fetch(url.pathname);
    }) as unknown as typeof globalThis.fetch,
    onPageUserChanged,
    onPageUserPresent,
  });
  return { transport, onPageUserChanged, onPageUserPresent, requested };
}

/** Answers one tag per request, each held until its `answer` runs, in whatever order they run. */
function heldAnswers() {
  const held: Array<(tag: string | undefined) => void> = [];
  return {
    fetch: () =>
      new Promise<Response>((resolve) => {
        held.push((tag) => {
          resolve(tagged(tag));
        });
      }),
    answer: async (index: number, tag: string | undefined) => {
      held[index]!(tag);
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

describe("a page's user tag", () => {
  it("hears nothing while answers name its user or no user", async () => {
    const answers = [tagged("u:a"), tagged(undefined), tagged("u:a")];
    const { transport, onPageUserChanged, requested } = page("u:a", async () => answers.shift()!);
    for (let read = 0; read < 3; read += 1) {
      transport.checkPageUser!();
      await vi.waitFor(() => expect(requested).toHaveLength(read + 1));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(requested).toEqual(Array(3).fill(PROJECT_USER_TAG_PATH));
    expect(onPageUserChanged).not.toHaveBeenCalled();
  });

  it("tells the page once per change, in either direction", async () => {
    const answers = ["u:b", "u:b", "signed-out", "signed-out"].map(tagged);
    const { transport, onPageUserChanged } = page("u:a", async () => answers.shift()!);
    for (const heard of [1, 1, 2, 2]) {
      transport.checkPageUser!();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(onPageUserChanged).toHaveBeenCalledTimes(heard);
    }
  });

  it("reads again after a read a trigger overlapped, since that read may predate the change", async () => {
    const held = heldAnswers();
    const { transport, onPageUserChanged, requested } = page("u:a", held.fetch);
    transport.checkPageUser!();
    transport.checkPageUser!();
    transport.checkPageUser!();
    await vi.waitFor(() => expect(requested).toHaveLength(1));
    await held.answer(0, "u:a");
    await vi.waitFor(() => expect(requested).toHaveLength(2));
    expect(onPageUserChanged).not.toHaveBeenCalled();
    await held.answer(1, "u:b");
    expect(onPageUserChanged).toHaveBeenCalledOnce();
    expect(requested).toHaveLength(2);
  });

  it("lets no answer to an older request move the tag back", async () => {
    const held = heldAnswers();
    const { transport, onPageUserChanged, requested } = page("u:a", held.fetch);
    const first = transport.requestSnapshot().catch(() => undefined);
    transport.checkPageUser!();
    await vi.waitFor(() => expect(requested).toHaveLength(2));
    await held.answer(1, "u:b");
    expect(onPageUserChanged).toHaveBeenCalledOnce();
    await held.answer(0, "u:a");
    await first;
    expect(onPageUserChanged).toHaveBeenCalledOnce();
  });

  it("ignores the header on an auth-disabled document, which has no tag", async () => {
    const { transport, onPageUserChanged, onPageUserPresent } = page(undefined, async () =>
      tagged("authored"),
    );
    await transport.requestSnapshot().catch(() => undefined);
    expect(onPageUserChanged).not.toHaveBeenCalled();
    expect(onPageUserPresent).not.toHaveBeenCalled();
  });

  it("says a user is there on each answer naming one, also the same one: a page may have missed the sign-out between", async () => {
    const answers = [PROJECT_SIGNED_OUT_USER_TAG, "u:a", "u:a", undefined].map(tagged);
    const { transport, onPageUserChanged, onPageUserPresent } = page("u:a", async () =>
      answers.shift()!,
    );
    for (const heard of [0, 1, 2, 2]) {
      transport.checkPageUser!();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(onPageUserPresent).toHaveBeenCalledTimes(heard);
    }
    expect(onPageUserChanged).toHaveBeenCalledTimes(2);
  });

  it("says nothing of a user from an answer older than the last it read", async () => {
    const held = heldAnswers();
    const { transport, onPageUserPresent, requested } = page(
      PROJECT_SIGNED_OUT_USER_TAG,
      held.fetch,
    );
    const first = transport.requestSnapshot().catch(() => undefined);
    transport.checkPageUser!();
    await vi.waitFor(() => expect(requested).toHaveLength(2));
    await held.answer(1, PROJECT_SIGNED_OUT_USER_TAG);
    await held.answer(0, "u:a");
    await first;
    expect(onPageUserPresent).not.toHaveBeenCalled();
  });
});

describe("what makes a page read its user", () => {
  it.each([
    ["/__karst/auth/sign-out", true],
    [`${ORIGIN}/__karst/auth/sign-in/email`, true],
    [new URL(`${ORIGIN}/__karst/auth/sign-up/email`), true],
    [new Request(`${ORIGIN}/__karst/auth/revoke-sessions`, { method: "POST" }), true],
    ["/__karst/auth/get-session", false],
    [`${ORIGIN}/__karst/auth/sign-in-view`, false],
    [PROJECT_USER_TAG_PATH, false],
    ["/_server/data/ref", false],
    ["/api/sign-out", false],
    ["https://elsewhere.test/__karst/auth/sign-out", false],
    ["http://", false],
  ])("%s: %s", (input, expected) => {
    expect(mayChangePageUser(input, ORIGIN)).toBe(expected);
  });

  function watchedView(visibilityState = "visible") {
    const documentTarget = Object.assign(new EventTarget(), { visibilityState });
    const send = vi.fn(async () => new Response("{}"));
    const view = Object.assign(new EventTarget(), {
      document: documentTarget,
      location: { origin: ORIGIN },
      fetch: send,
    });
    const check = vi.fn();
    watchPageUser(view as unknown as Window, check);
    return { view: view as unknown as Window, documentTarget, send, check };
  }

  it("asks when the page regains focus or becomes visible, and not when it is hidden", () => {
    const { view, documentTarget, check } = watchedView();
    view.dispatchEvent(new Event("focus"));
    expect(check).toHaveBeenCalledTimes(1);
    documentTarget.dispatchEvent(new Event("visibilitychange"));
    expect(check).toHaveBeenCalledTimes(2);
    documentTarget.visibilityState = "hidden";
    documentTarget.dispatchEvent(new Event("visibilitychange"));
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("asks once page code's login call is answered, read or not, and passes its answer on", async () => {
    const { view, send, check } = watchedView();
    const init = { method: "POST" };
    const answer = await view.fetch("/__karst/auth/sign-out", init);
    expect(send).toHaveBeenCalledWith("/__karst/auth/sign-out", init);
    expect(answer.status).toBe(200);
    await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(1));
    await view.fetch("/api/me");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("does not ask after page code reads the sign-in view, which a sign-in form does on mount", async () => {
    const { view, send, check } = watchedView();
    await view.fetch("/__karst/auth/sign-in-view");
    expect(send).toHaveBeenCalledWith("/__karst/auth/sign-in-view", undefined);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(check).not.toHaveBeenCalled();
  });

  it("asks after a login call that failed, and still rejects to its caller", async () => {
    const { view, send, check } = watchedView();
    send.mockRejectedValueOnce(new TypeError("network"));
    await expect(view.fetch("/__karst/auth/sign-out")).rejects.toThrow("network");
    await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(1));
  });
});
