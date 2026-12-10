// Guest network relay requests, run as the root process on the browser runtime (`relay-page.js`). Each step is
// one request the browser runtime's guest processes make; `RESULT` reports its outcome, the cause's code
// when it failed, and how long it took. `STEPS` (argv-free: the test edits the list) selects the
// steps.
const STEPS = /*STEPS*/ ["subscription fetch", "api-key fetch", "bearer fetch"]; /*STEPS*/

const steps = {
  // Pi's Anthropic token refresh (`auth/oauth/anthropic.js`): fetch, so the runtime `fetch` routes it.
  "subscription fetch": async () => {
    const response = await fetch("https://platform.claude.com/v1/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ grant_type: "refresh_token" }),
    });
    return { status: response.status, text: (await response.text()).slice(0, 200) };
  },
  // The model bridge's API-key transport (`self.fetch`): api.anthropic.com stays on the page.
  "api-key fetch": async () => {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": "sk-ant-api03-key", "content-type": "application/json" },
      body: "{}",
    });
    return { status: response.status, text: await response.text() };
  },
  // The model bridge's subscription transport: the runtime `fetch` routes a Bearer to api.anthropic.com
  // to the relay.
  "bearer fetch": async () => {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        authorization: "Bearer sk-ant-oat01-subscription",
        "content-type": "application/json",
      },
      body: "{}",
    });
    return { status: response.status, text: (await response.text()).slice(0, 200) };
  },
  // A subscription model call answered as a stream (SSE), read chunk by chunk.
  "sse fetch": async () => {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        authorization: "Bearer sk-ant-oat01-subscription",
        "content-type": "application/json",
      },
      body: '{"stream":true}',
    });
    const decoder = new TextDecoder();
    let text = "";
    for await (const chunk of response.body) text += decoder.decode(chunk, { stream: true });
    return { status: response.status, contentType: response.headers.get("content-type"), text };
  },
  // Node's `net` to a named host: the relay is asked for the name. The stand-in relay refuses the
  // stream after its first bytes, so the socket ends with `close` (and maybe `error`).
  "net connect": () =>
    new Promise((resolve) => {
      const events = [];
      let remoteAddress;
      const socket = require("net").connect(443, "github.com", () => {
        remoteAddress = socket.remoteAddress;
        events.push("connect");
        socket.write("ping");
      });
      socket.on("error", (error) => events.push(`error ${error.code ?? ""}`));
      socket.on("close", () => resolve({ remoteAddress, events }));
      socket.resume();
    }),
  // Node's `tls` over the relay's TLS stream, by the name; refused after its ClientHello.
  "tls connect": () =>
    new Promise((resolve) => {
      const events = [];
      const socket = require("tls").connect({ host: "api.github.com", port: 443 });
      socket.on("secureConnect", () => events.push("secureConnect"));
      socket.on("error", () => events.push("error"));
      socket.on("close", () => resolve({ events }));
    }),
};

void (async () => {
  const result = {};
  for (const name of STEPS) {
    const started = Date.now();
    try {
      result[name] = { ok: true, ...(await steps[name]()), ms: Date.now() - started };
    } catch (error) {
      result[name] = {
        ok: false,
        code: String(error?.cause?.code ?? error?.code ?? ""),
        message: String(error?.cause?.message ?? error?.message ?? error).slice(0, 300),
        ms: Date.now() - started,
      };
    }
  }
  process.stdout.write(`RESULT ${JSON.stringify(result)}\n`);
  process.exit(0);
})();
