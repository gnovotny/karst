// The guest network relay's hosts: the single list of hosts karstbox's WISP relay admits
// (the relay's `ALLOW_HOSTNAME`). The relay's configuration and the browser runtime's routing both
// read this list.
//
// Problem: subscription logins (Claude Pro/Max, ChatGPT/Codex, GitHub Copilot, Kimi Code, Meta,
// SuperGrok/X Premium) refuse browser origins (CORS) at some of their device, token, refresh and
// model endpoints, and a subscription credential never goes through the page's `fetch`. With a
// relay configured (`[HUMAN]` 2026-10-04, second ruling) they go over it, as the guest's Node
// networking does; every other URL keeps the page's `fetch`.
//
// Four listed hosts stay on the page's `fetch` (`PAGE_FETCHED_HOSTS`): `api.anthropic.com`,
// `api.openai.com`, `api.x.ai` and `openrouter.ai` accept the browser (an API key, OpenRouter's key
// exchange). On the first three a subscription token is a bearer, so the credential, not the host,
// chooses that request's route: a subscription bearer takes the relay (`SUBSCRIPTION_BEARERS`). On
// `api.anthropic.com` every bearer is one (its API key is `x-api-key`). On `api.openai.com` the API
// key is an `sk-` bearer; any other is a Sign in with ChatGPT token (Pi's `isChatGPTSignIn` rule),
// whose model requests OpenAI answers without CORS (dogfood, 2026-10-22: refused through the page,
// answered over the relay). On `api.x.ai` the API key is an `xai-` bearer; any other is an xAI
// sign-in token (`[HUMAN]` 2026-11-26). OpenRouter's API key is itself a bearer and stays on the page,
// except on OpenRouter's Anthropic-format endpoint (`RELAYED_PATHS`): Pi's Anthropic client sends
// `anthropic-*` headers OpenRouter's browser preflight does not allow, so the path takes the relay.

/** Hosts the relay admits, each with all its subdomains (the relay's own match). */
export const GUEST_RELAY_HOSTS = Object.freeze([
  "platform.claude.com",
  "api.anthropic.com",
  "auth.openai.com",
  "api.openai.com",
  "chatgpt.com",
  "github.com",
  "api.github.com",
  "api.individual.githubcopilot.com",
  "api.business.githubcopilot.com",
  "api.enterprise.githubcopilot.com",
  "openrouter.ai",
  // Kimi Code: device flow and refresh on auth.kimi.com, models on api.kimi.com/coding.
  "auth.kimi.com",
  "api.kimi.com",
  // Meta: device flow on auth.meta.com; api.meta.ai mints the model key (muse-code/key) and serves
  // the models (/v1).
  "auth.meta.com",
  "api.meta.ai",
  // xAI: device flow and refresh on auth.x.ai; its API key's models stay on the page.
  "auth.x.ai",
  "api.x.ai",
  // TypeSafe's Jev API admits only its console origin (CORS, observed 2026-10-04), so it is never page-fetched.
  "api.typesafe.ai",
  // The classifier through Pi's other System One providers (classifier provider choice, 2026-10-20). Pi posts to
  // `ai-gateway.vercel.sh/typesafe/v1/systemone`, `opencode.ai/inference/v1/systemone` and
  // `api.cloudflare.com/client/v4/accounts/<account>/ai/run`; none is relied on to admit the
  // sandbox origin, so they take the relay. OpenRouter's classifier goes through the page: the model
  // bridge's `openrouter` route, or `openrouter.ai` itself for Karst keys.
  "ai-gateway.vercel.sh",
  "opencode.ai",
  "api.cloudflare.com",
]);

/** Listed hosts whose requests a browser guest's `fetch` still sends through the page. */
export const PAGE_FETCHED_HOSTS = Object.freeze([
  "api.anthropic.com",
  "api.openai.com",
  "api.x.ai",
  "openrouter.ai",
]);

/** Page-fetched hosts on which a bearer can be a subscription token, and which bearers are. */
const SUBSCRIPTION_BEARERS = Object.freeze([
  { host: "api.anthropic.com", subscription: () => true },
  { host: "api.openai.com", subscription: (token) => !token.startsWith("sk-") },
  { host: "api.x.ai", subscription: (token) => !token.startsWith("xai-") },
]);

/** Page-fetched hosts' paths that take the relay whatever the credential. */
const RELAYED_PATHS = Object.freeze([{ host: "openrouter.ai", path: "/api/v1/messages" }]);

/** Whether `hostname` is `name` or a subdomain of it (`evilanthropic.com` is not `anthropic.com`'s). */
function under(hostname, name) {
  return hostname === name || hostname.endsWith(`.${name}`);
}

/** Whether the relay admits a URL's `hostname` (lowercased; trailing dots are refused). */
export function relayAdmits(hostname) {
  const name = String(hostname).toLowerCase();
  return GUEST_RELAY_HOSTS.some((listed) => under(name, listed));
}

/**
 * Whether a browser guest's `fetch` of `hostname` needs the relay, never the page: a listed host other
 * than the page-fetched ones, a page-fetched host whose `bearer` (the request's
 * `Authorization: Bearer` token) is a subscription token there, or a page-fetched host's relayed
 * `path` (the URL's pathname).
 */
export function relayRouted(hostname, { bearer, path } = {}) {
  const name = String(hostname).toLowerCase();
  if (!relayAdmits(name)) return false;
  if (
    bearer !== undefined &&
    SUBSCRIPTION_BEARERS.some(({ host, subscription }) => under(name, host) && subscription(bearer))
  )
    return true;
  if (RELAYED_PATHS.some((relayed) => under(name, relayed.host) && relayed.path === path))
    return true;
  return !PAGE_FETCHED_HOSTS.some((listed) => under(name, listed));
}
