// Sign-in URLs: OpenRouter's behind its sign-in page and, in karstbox, onto the return page; which
// pastes are a callback.
import { expect, test } from "vitest";
import { loopbackCallback, openRouterSignInUrl, pastedReturn } from "../src/panel/oauth-return";

const ORIGIN = "http://127.0.0.1:3000";
const LOOPBACK = "http://127.0.0.1:4242/oauth/callback/u1";
const OPENROUTER = `https://openrouter.ai/auth?${new URLSearchParams({ callback_url: LOOPBACK, code_challenge: "c1", code_challenge_method: "S256" })}`;
const CHATGPT = `https://auth.openai.com/api/accounts/authorize?${new URLSearchParams({
  client_id: "dynamic_agent_client",
  redirect_uri: "http://127.0.0.1:1455/auth/callback",
  state: "s1",
})}`;

test("OpenRouter's authorize URL opens behind its sign-in page, returning to karstbox there", () => {
  const authorize = (raw: string | null) => {
    if (raw === null) throw new Error("not rewritten");
    const url = new URL(raw);
    expect(url.origin + url.pathname).toBe("https://openrouter.ai/sign-in");
    return new URL(url.searchParams.get("redirect_url") ?? "");
  };
  const local = authorize(openRouterSignInUrl(OPENROUTER, null));
  expect(local.href).toBe(OPENROUTER);
  const returned = authorize(openRouterSignInUrl(OPENROUTER, ORIGIN));
  expect(returned.origin + returned.pathname).toBe("https://openrouter.ai/auth");
  expect(returned.searchParams.get("callback_url")).toBe(`${ORIGIN}/host/oauth-return.html`);
  expect(returned.searchParams.get("code_challenge")).toBe("c1");
});

test("only OpenRouter's authorize URL is rewritten", () => {
  expect(
    openRouterSignInUrl(
      "https://auth.openai.com/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback",
      ORIGIN,
    ),
  ).toBeNull();
  expect(
    openRouterSignInUrl("https://openrouter.ai.evil.example/auth?callback_url=x", ORIGIN),
  ).toBeNull();
  expect(openRouterSignInUrl("https://openrouter.ai/auth?code_challenge=c", null)).toBeNull();
});

test("a loopback callback is a sign-in's http redirect_uri on 127.0.0.1 or localhost, matched by origin and path", () => {
  expect(loopbackCallback(CHATGPT)?.href).toBe("http://127.0.0.1:1455/auth/callback");
  expect(
    loopbackCallback(
      "https://auth.openai.com/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback",
    )?.host,
  ).toBe("localhost:1455");
  for (const raw of [
    OPENROUTER,
    "https://claude.ai/oauth/authorize?redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback",
    "https://auth.example.test/authorize?redirect_uri=http%3A%2F%2F127.0.0.1.evil.example%2Fcb",
    "not a url",
  ]) {
    expect(loopbackCallback(raw), raw).toBeNull();
  }
  const callback = new URL("http://127.0.0.1:1455/auth/callback");
  expect(pastedReturn(" http://127.0.0.1:1455/auth/callback?code=c&state=s \n", callback)).toBe(
    true,
  );
  expect(pastedReturn("http://127.0.0.1:1455/auth/callback?error=access_denied", callback)).toBe(
    true,
  );
  for (const value of [
    "http://127.0.0.1:1456/auth/callback?code=c",
    "http://localhost:1455/auth/callback?code=c",
    "http://127.0.0.1:1455/callback?code=c",
    "http://127.0.0.1:1455/auth/callback?state=s",
    "c",
  ]) {
    expect(pastedReturn(value, callback), value).toBe(false);
  }
});
