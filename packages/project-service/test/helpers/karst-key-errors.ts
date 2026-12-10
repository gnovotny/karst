// The `errorMessage` Pi gives a failed `karst` request, made by pi-ai's own `streamSimple` against a
// local server that answers as OpenRouter does: 403 and 402 for a Karst key's exhausted limit (the
// Karst keys design's verbatim body), 404 for a model outside the guardrail, an error inside a 200
// stream, a 402 without a limit source and a 403 naming another limit source, and the 402 for an
// output cap the key cannot afford (naming 9,500 tokens, 500, or none). Pi delivers a request
// failure only as this text, so the tests feed it to the fake Pi.
import { readFileSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export type KarstErrorCase =
  | "403"
  | "402"
  | "404"
  | "200"
  | "402-no-source"
  | "403-other-source"
  | "402-afford"
  | "402-afford-low"
  | "402-afford-no-n";

const CASES: readonly KarstErrorCase[] = [
  "403",
  "402",
  "404",
  "200",
  "402-no-source",
  "403-other-source",
  "402-afford",
  "402-afford-low",
  "402-afford-no-n",
];
export type KarstErrorApi = "openai-completions" | "anthropic-messages";

const EXHAUSTED = {
  error: {
    code: 403,
    message: "Key limit exceeded (total limit). …",
    metadata: {
      limit_source: "openrouter_key_limit",
      scope: "key_limit",
      limit_usd: 0.05,
      spend_usd: 0.105,
      resets_at: null,
    },
  },
};
const GUARDRAIL = {
  error: {
    code: 404,
    message: "No allowed providers",
    metadata: { ineligibility_reasons: [{ reason: "model-ignored-by-guardrail" }] },
  },
};

/**
 * OpenRouter's 402 for a request whose `max_tokens` the key cannot pay for, with no
 * `limit_source`. The Messages body is the one captured live (agent web search receipt, karst-1,
 * its key hash redacted); the Chat Completions body is OpenRouter's usual error shape around the
 * same message.
 */
function unaffordable(api: KarstErrorApi, afford: number | undefined): unknown {
  const message =
    "This request requires more credits, or fewer max_tokens." +
    (afford === undefined
      ? ""
      : ` You requested up to 32000 tokens, but can only afford ${String(afford)}.`) +
    " To increase, visit https://openrouter.ai/workspaces/karst/keys/[key-hash-redacted] and" +
    " adjust the key's total limit";
  return api === "anthropic-messages"
    ? {
        type: "error",
        error: { type: "billing_error", message, error_type: "payment_required" },
        request_id: "gen-1796053873-JyYMf9BGz41MPyC59kzt",
        metadata: { provider_name: null },
      }
    : { error: { code: 402, message, metadata: { provider_name: null } } };
}

interface StreamEvent {
  readonly type: string;
  readonly error?: { readonly errorMessage?: string };
  readonly message?: { readonly errorMessage?: string };
}

// pi-ai is Pi's own dependency, not the service's.
const PI_AI = join(
  dirname(
    realpathSync(
      join(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), ".."),
    ),
  ),
  "pi-ai/dist",
);

/** Each case's `errorMessage` per api, by one request each through pi-ai to a local server. */
export async function karstErrorMessages(): Promise<
  Record<KarstErrorApi, Record<KarstErrorCase, string>>
> {
  let answer: KarstErrorCase = "403";
  let answerApi: KarstErrorApi = "openai-completions";
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      if (answer === "200") {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(
          `data: ${JSON.stringify({ id: "gen-1", error: { ...EXHAUSTED.error, code: 402, message: "Insufficient credits" } })}\n\n`,
        );
        return;
      }
      const bodies: Record<Exclude<KarstErrorCase, "200">, unknown> = {
        "403": EXHAUSTED,
        "402": { error: { ...EXHAUSTED.error, code: 402 } },
        "404": GUARDRAIL,
        // Credits, not a key's limit: OpenRouter's account balance ran out.
        "402-no-source": { error: { code: 402, message: "Insufficient credits" } },
        "403-other-source": {
          error: {
            ...EXHAUSTED.error,
            metadata: { ...EXHAUSTED.error.metadata, limit_source: "openrouter_workspace_limit" },
          },
        },
        "402-afford": unaffordable(answerApi, 9_500),
        "402-afford-low": unaffordable(answerApi, 500),
        "402-afford-no-n": unaffordable(answerApi, undefined),
      };
      response.writeHead(Number(answer.slice(0, 3)), { "content-type": "application/json" });
      response.end(JSON.stringify(bodies[answer]));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const catalog = JSON.parse(
    readFileSync(join(PI_AI, "providers/data/openrouter.json"), "utf8"),
  ) as Record<string, Record<string, Record<string, unknown>>>;
  const out = {} as Record<KarstErrorApi, Record<KarstErrorCase, string>>;
  try {
    for (const api of ["openai-completions", "anthropic-messages"] as const) {
      const { streamSimple } = (await import(
        pathToFileURL(join(PI_AI, "api", `${api}.js`)).href
      )) as {
        streamSimple(
          model: unknown,
          context: unknown,
          options: { readonly apiKey: string },
        ): AsyncIterable<StreamEvent>;
      };
      const model = {
        ...Object.values(catalog[api]!)[0]!,
        provider: "karst",
        api,
        baseUrl: `http://127.0.0.1:${String(port)}/api/v1`,
      };
      out[api] = {} as Record<KarstErrorCase, string>;
      answerApi = api;
      for (const each of CASES) {
        answer = each;
        let text: string | undefined;
        for await (const event of streamSimple(
          model,
          { messages: [{ role: "user", content: "hi", timestamp: 1 }] },
          { apiKey: "sk-or-v1-fixture" },
        )) {
          if (event.type === "error") text = event.error?.errorMessage;
          if (event.type === "done") text = event.message?.errorMessage;
        }
        if (text === undefined) throw new Error(`pi-ai gave no error for ${api} ${each}`);
        out[api][each] = text;
      }
    }
  } finally {
    server.close();
  }
  return out;
}
