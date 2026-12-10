// Diagnostic for karstbox's Sign in with ChatGPT `invalid_grant` (receipts/
// browser-runtime-phase-e-siwc-invalid-grant-2026-10-22.md): a native replica of pi-ai 1.3.0's
// login (`auth/oauth/openai-chatgpt.js`), with a fresh host ID. It prints only the exchange's
// status, OpenAI's error body, or which token fields arrived; no token value is printed or stored.
// Needs port 1455 free (stop dogfood).
// pnpm --filter @karst/browser-runtime exec tsx harness/scripts/probe-siwc-exchange.mts [--epoxy] [--client <oaiapp_ id>] [--agent <name>]
// --epoxy sends the exchange as the browser runtime does: the runtime image's epoxy over a local
// WISP relay, the body as a stream with duplex half (run dogfood once first to build the image).
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { parseArgs } from "node:util";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { startWispRelay } from "../src/wisp-relay.js";
import { EPOXY_IMAGE_ROOT } from "../../src/relay-image.js";
import { IMAGE_ROOT } from "../../src/image.js";

const { values } = parseArgs({
  options: {
    client: { type: "string" },
    agent: { type: "string", default: "Karst" },
    epoxy: { type: "boolean", default: false },
  },
});
const REDIRECT_URI = "http://127.0.0.1:1455/auth/callback";
const b64url = (buffer) => buffer.toString("base64url");
const verifier = b64url(randomBytes(32));
const challenge = b64url(createHash("sha256").update(verifier).digest());
const state = b64url(randomBytes(32));
const authorize = new URL("https://auth.openai.com/api/accounts/authorize");
authorize.search = new URLSearchParams({
  client_id: values.client ?? "dynamic_agent_client",
  agent_name_hint: values.agent,
  ext_agent_host_id: `urn:uuid:${randomUUID()}`,
  response_type: "code",
  redirect_uri: REDIRECT_URI,
  resource: "https://api.openai.com/v1",
  scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
  state,
  code_challenge: challenge,
  code_challenge_method: "S256",
  nonce: b64url(randomBytes(32)),
}).toString();

const server = createServer((request, response) => {
  void onCallback(request, response).catch((error: unknown) => {
    console.error("exchange failed:", error);
    process.exit(1);
  });
});

async function onCallback(request: IncomingMessage, response: ServerResponse) {
  const url = new URL(request.url ?? "/", REDIRECT_URI);
  if (url.pathname !== "/auth/callback") return void response.writeHead(404).end();
  response
    .writeHead(200, { "content-type": "text/plain" })
    .end("Probe received the callback; see the terminal.\n");
  server.close();
  if (url.searchParams.get("error"))
    return console.log("authorization error:", url.searchParams.get("error"));
  if (url.searchParams.get("state") !== state) return console.log("state mismatch");
  const clientId = url.searchParams.get("client_id");
  console.log(`callback: issued client_id=${clientId}, at ${new Date().toISOString()}`);
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: clientId!,
    code: url.searchParams.get("code")!,
    code_verifier: verifier,
    redirect_uri: REDIRECT_URI,
    resource: "https://api.openai.com/v1",
  });
  const headers = [
    ["accept", "application/json"],
    ["content-type", "application/x-www-form-urlencoded"],
  ] as [string, string][];
  const token = values.epoxy
    ? await epoxyClient!.fetch("https://auth.openai.com/api/accounts/oauth/token", {
        method: "POST",
        headers,
        body: new Response(new TextEncoder().encode(form.toString())).body,
        duplex: "half",
      } as RequestInit)
    : await fetch("https://auth.openai.com/api/accounts/oauth/token", {
        method: "POST",
        headers,
        body: form,
      });
  const text = await token.text();
  if (!token.ok) return console.log(`exchange ${token.status}: ${text}`);
  const data = JSON.parse(text);
  console.log(
    `exchange ${token.status}: OK; fields ${Object.keys(data).join(", ")}; scope=${data.scope ?? "?"} (values not shown, nothing stored)`,
  );
  process.exit(0);
}

// The runtime's transport: epoxy from the runtime image over a local WISP relay.
let epoxyClient:
  | { fetch(url: string, init: RequestInit): Promise<Response>; userAgent: string }
  | undefined;
if (values.epoxy) {
  const EPOXY = join(IMAGE_ROOT, "tree", EPOXY_IMAGE_ROOT);
  const relay = await startWispRelay({
    admit: (host) => host === "auth.openai.com",
    forward: (host, port) => ({ host, port }),
  });
  const epoxy = await import(`${EPOXY}/full.js`);
  await epoxy.init({ module_or_path: await readFile(`${EPOXY}/full.wasm`) });
  const provider = new epoxy.JsProvider(
    (host: string, protocol?: string) =>
      new Promise((resolve, reject) => {
        const ws = new WebSocket(host, protocol ? [protocol] : []);
        ws.binaryType = "arraybuffer";
        ws.addEventListener("error", reject, { once: true });
        ws.addEventListener(
          "open",
          () => {
            const readable = new ReadableStream({
              start(controller) {
                ws.onmessage = ({ data }) =>
                  controller.enqueue(typeof data === "string" ? data : new Uint8Array(data));
                ws.onerror = (err) => controller.error(err);
                ws.onclose = () => {
                  try {
                    controller.close();
                  } catch {}
                };
              },
              cancel() {
                ws.close();
              },
            });
            const writable = new WritableStream({
              write(chunk) {
                ws.send(chunk);
              },
              close() {
                ws.close();
              },
              abort() {
                ws.close();
              },
            });
            resolve([readable, writable]);
          },
          { once: true },
        );
      }),
  );
  epoxyClient = new epoxy.EpoxyClient(
    new epoxy.WispSocketProvider(provider, relay.url, () => ({ builders: [], requiredExts: [] })),
  );
}
server.listen(1455, "127.0.0.1", () => {
  console.log(
    `mode: client_id=${values.client ?? "dynamic_agent_client"}, agent_name_hint=${values.agent}, exchange via ${values.epoxy ? `epoxy (${epoxyClient!.userAgent})` : "node fetch"}`,
  );
  console.log(`open this in your browser and sign in:\n\n${authorize}\n`);
});
