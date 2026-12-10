import { describe, expect, it, vi } from "vitest";

import {
  createClassifierClient,
  CLASSIFIER_CONFIGURATION,
  CLASSIFIER_MODELS,
  CLASSIFIER_UNAVAILABLE_CODE,
  type ClassifierSelection,
  type ClassifierClientOptions,
  type ClassifierQuestion,
  type ClassifierWireRecord,
} from "@karst/classifier/client";
import { PiWorkerEndedError } from "../src/pi-worker-host.js";
import { apiKeySelection } from "./helpers/api-key-selection.js";

const KEY = "tsk-secret-key-123";
const questions: Record<string, ClassifierQuestion> = {
  pick: { type: "choice", instructions: "which?", criteria: { a: "first", b: null } },
  yes: { type: "noul", instructions: "is it?" },
};
const good = {
  model: "jev-1.13.0",
  answers: {
    pick: { type: "choice", choice: "a", confidence: 0.8, probabilities: { a: 0.8, b: 0.2 } },
    yes: { type: "noul", noul: 0.9 },
  },
  usage: { input_tokens: 40, output_tokens: 3 },
};
const typesafe = apiKeySelection(KEY);

function client(
  fetch: (url: string, init: RequestInit) => Promise<Response>,
  extra: Partial<ClassifierClientOptions> = {},
) {
  return createClassifierClient({
    selection: typesafe,
    fetch: fetch as typeof globalThis.fetch,
    egressAvailable: true,
    ...extra,
  });
}
const ask = (c: ReturnType<typeof client>, overrides: object = {}) =>
  c.ask({ state: { text: "hello" }, questions, purpose: "test", ...overrides });

describe("Classifier client", () => {
  it("sends TypeSafe's request through Pi and returns validated choice and noul answers", async () => {
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      expect(String(url)).toBe("https://api.typesafe.ai/v1/systemone");
      expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
      expect(init.redirect).toBe("error");
      expect(JSON.parse(init.body as string)).toEqual({
        state: { text: "hello" },
        model: "jev-1.13.0",
        questions,
      });
      return Response.json(good);
    });
    const result = await ask(client(fetch));
    expect(fetch).toHaveBeenCalledOnce();
    expect(result).toEqual({
      ok: true,
      model: "jev-1.13.0",
      usage: { inputTokens: 40, outputTokens: 3 },
      answers: {
        pick: { type: "choice", choice: "a", confidence: 0.8, probabilities: { a: 0.8, b: 0.2 } },
        yes: { type: "noul", noul: 0.9 },
      },
    });
  });

  it("names each supported model, which Pi's catalog serves within the request limit", async () => {
    for (const entry of CLASSIFIER_MODELS) {
      const { models } = await apiKeySelection(KEY, entry, { CLOUDFLARE_ACCOUNT_ID: "acct" })();
      const catalog = await models.getModelOfType("classifier", entry.provider, entry.catalogModel);
      expect(catalog, entry.catalogModel).toBeDefined();
      // A request within the limits never exceeds the model's context window.
      expect(catalog!.contextWindow, entry.catalogModel).toBeGreaterThanOrEqual(
        CLASSIFIER_CONFIGURATION.maxRequestTokens,
      );
    }
    const seen: { url: string; body: unknown }[] = [];
    const fetch = async (url: string, init: RequestInit) => {
      seen.push({ url: String(url), body: JSON.parse(init.body as string) });
      return Response.json(
        String(url).includes("cloudflare")
          ? { success: true, result: { state: "Completed", result: good } }
          : good,
      );
    };
    const openrouter = createClassifierClient({
      selection: apiKeySelection(KEY, "openrouter"),
      fetch: fetch as typeof globalThis.fetch,
      egressAvailable: false,
    });
    expect(await ask(openrouter)).toMatchObject({ ok: true, model: "typesafe/jev-1.13" });
    // A Karst key reaches the same OpenRouter endpoint under its own provider.
    const karst = createClassifierClient({
      selection: apiKeySelection(KEY, "karst"),
      fetch: fetch as typeof globalThis.fetch,
      egressAvailable: false,
    });
    expect(await ask(karst)).toMatchObject({ ok: true, model: "typesafe/jev-1.13" });
    const cloudflare = createClassifierClient({
      selection: apiKeySelection(KEY, "cloudflare-workers-ai", { CLOUDFLARE_ACCOUNT_ID: "acct" }),
      fetch: fetch as typeof globalThis.fetch,
      egressAvailable: true,
    });
    expect(await ask(cloudflare)).toMatchObject({ ok: true, model: "typesafe/jev" });
    expect(seen).toEqual([
      {
        url: "https://openrouter.ai/api/v1/systemone",
        body: { model: "typesafe/jev-1.13", state: { text: "hello" }, questions },
      },
      {
        url: "https://openrouter.ai/api/v1/systemone",
        body: { model: "typesafe/jev-1.13", state: { text: "hello" }, questions },
      },
      {
        url: "https://api.cloudflare.com/client/v4/accounts/acct/ai/run",
        body: { model: "typesafe/jev", input: { state: { text: "hello" }, questions } },
      },
    ]);
  });

  it("sends Pi's declared question shape to a non-System-One model and reads its answers", async () => {
    // OpenAI Decisions, outside CLASSIFIER_MODELS, as the evaluation replay calls it.
    const luna = apiKeySelection(KEY, {
      provider: "openai",
      catalogModel: "gpt-6-luna",
      model: "gpt-6-luna",
      nodeEgress: true,
    });
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      expect(String(url)).toBe("https://api.openai.com/v1/decisions");
      // The null criterion and the noul without criteria arrive as an option and a predicate without descriptions.
      expect(JSON.parse(init.body as string)).toEqual({
        model: "gpt-6-luna",
        input: JSON.stringify({ text: "hello" }),
        questions: [
          {
            type: "choice",
            name: "pick",
            instructions: "which?",
            choices: [{ value: "a", description: "first" }, { value: "b" }],
          },
          { type: "predicate", name: "yes", instructions: "is it?" },
        ],
      });
      return Response.json({
        usage: { input_tokens: 40, output_tokens: 0 },
        answers: [
          {
            name: "pick",
            type: "choice",
            choice: "b",
            confidence: 0.7,
            probabilities: [
              { value: "a", probability: 0.3 },
              { value: "b", probability: 0.7 },
            ],
          },
          { name: "yes", type: "predicate", probability: 0.2 },
        ],
      });
    });
    const result = await ask(
      createClassifierClient({
        selection: luna,
        fetch: fetch as typeof globalThis.fetch,
        egressAvailable: true,
      }),
    );
    expect(fetch).toHaveBeenCalledOnce();
    expect(result).toEqual({
      ok: true,
      model: "gpt-6-luna",
      usage: { inputTokens: 40, outputTokens: 0 },
      answers: {
        pick: { type: "choice", choice: "b", confidence: 0.7, probabilities: { a: 0.3, b: 0.7 } },
        yes: { type: "noul", noul: 0.2 },
      },
    });
  });

  it.each([
    ["missing answer", { ...good, answers: { pick: good.answers.pick } }],
    ["wrong answer type", { ...good, answers: { ...good.answers, yes: good.answers.pick } }],
    [
      "choice outside options",
      { ...good, answers: { ...good.answers, pick: { ...good.answers.pick, choice: "zzz" } } },
    ],
    [
      "probability for unknown option",
      {
        ...good,
        answers: {
          ...good.answers,
          pick: { ...good.answers.pick, probabilities: { a: 0.5, zzz: 0.5 } },
        },
      },
    ],
    [
      "probability missing an option",
      {
        ...good,
        answers: { ...good.answers, pick: { ...good.answers.pick, probabilities: { a: 1 } } },
      },
    ],
    [
      "probability above 1",
      {
        ...good,
        answers: {
          ...good.answers,
          pick: { ...good.answers.pick, probabilities: { a: 1.5, b: 0 } },
        },
      },
    ],
    [
      "confidence above 1",
      { ...good, answers: { ...good.answers, pick: { ...good.answers.pick, confidence: 2 } } },
    ],
    [
      "noul out of range",
      { ...good, answers: { ...good.answers, yes: { type: "noul", noul: 1.5 } } },
    ],
    ["no usage", { model: good.model, answers: good.answers }],
  ])("refuses an invalid response: %s", async (_name, body) => {
    const result = await ask(client(async () => Response.json(body)));
    expect(result).toMatchObject({
      ok: false,
      code: CLASSIFIER_UNAVAILABLE_CODE,
      reason: "invalid-response",
    });
  });

  it("keeps readable usage on an invalid response", async () => {
    const result = await ask(
      client(async () =>
        Response.json({
          ...good,
          answers: { ...good.answers, pick: { ...good.answers.pick, choice: "zzz" } },
        }),
      ),
    );
    expect(result).toMatchObject({
      reason: "invalid-response",
      usage: { inputTokens: 40, outputTokens: 3 },
    });
  });

  it("refuses with KST_CLASSIFIER_UNAVAILABLE for each unavailable reason", async () => {
    const reasons = async (c: ReturnType<typeof client>, overrides?: object) => {
      const r = await ask(c, overrides);
      return r.ok ? "ok" : `${r.code}:${r.reason}`;
    };
    const unsent = vi.fn(async () => Response.json(good));
    const withoutCredential = async (): Promise<ClassifierSelection> => ({
      ...(await typesafe()),
      model: CLASSIFIER_MODELS.find((entry) => entry.provider === "openrouter")!,
    });
    expect(await reasons(client(unsent, { selection: withoutCredential }))).toBe(
      "KST_CLASSIFIER_UNAVAILABLE:missing-key",
    );
    // A saved karst classifier without a Karst key refuses the same way, never on another provider's key.
    const karstWithoutKey = async (): Promise<ClassifierSelection> => ({
      ...(await apiKeySelection(KEY, "openrouter")()),
      model: CLASSIFIER_MODELS.find((entry) => entry.provider === "karst")!,
    });
    expect(await reasons(client(unsent, { selection: karstWithoutKey }))).toBe(
      "KST_CLASSIFIER_UNAVAILABLE:missing-key",
    );
    expect(
      await reasons(
        client(unsent, {
          selection: () => {
            throw new Error("unreadable classifier.json");
          },
        }),
      ),
    ).toBe("KST_CLASSIFIER_UNAVAILABLE:missing-key");
    expect(await reasons(client(unsent, { egressAvailable: false }))).toBe(
      "KST_CLASSIFIER_UNAVAILABLE:egress-unavailable",
    );
    expect(unsent).not.toHaveBeenCalled();
    expect(await reasons(client(async () => new Response("no", { status: 401 })))).toBe(
      "KST_CLASSIFIER_UNAVAILABLE:rejected-key",
    );
    expect(await reasons(client(async () => new Response("no", { status: 403 })))).toBe(
      "KST_CLASSIFIER_UNAVAILABLE:http-error",
    );
    // The credential is checked before egress.
    expect(
      await reasons(client(unsent, { selection: withoutCredential, egressAvailable: false })),
    ).toBe("KST_CLASSIFIER_UNAVAILABLE:missing-key");
    expect(await reasons(client(async () => new Response("busy", { status: 529 })))).toBe(
      "KST_CLASSIFIER_UNAVAILABLE:http-error",
    );
    expect(
      await reasons(
        client(async () => {
          throw new TypeError("network");
        }),
      ),
    ).toBe("KST_CLASSIFIER_UNAVAILABLE:egress-unavailable");
    expect(await reasons(client(async () => new Response("not json")))).toBe(
      "KST_CLASSIFIER_UNAVAILABLE:invalid-response",
    );
    const controller = new AbortController();
    controller.abort();
    expect(await reasons(client(unsent), { signal: controller.signal })).toBe(
      "KST_CLASSIFIER_UNAVAILABLE:aborted",
    );
    const hang = (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) =>
        init.signal!.addEventListener("abort", () => reject(new Error("aborted"))),
      );
    expect(
      await reasons(
        client(hang, { configuration: { ...CLASSIFIER_CONFIGURATION, timeoutMs: 10 } }),
      ),
    ).toBe("KST_CLASSIFIER_UNAVAILABLE:timeout");
    const late = new AbortController();
    const pending = reasons(client(hang), { signal: late.signal });
    setTimeout(() => late.abort(), 5);
    expect(await pending).toBe("KST_CLASSIFIER_UNAVAILABLE:aborted");
  });

  // Natively each models call is a Pi Worker request, which can reject where Pi never threw.
  it("codes a Pi call that rejects as egress-unavailable, never missing-key, and never throws", async () => {
    const reasons = async (c: ReturnType<typeof client>) => {
      const r = await ask(c);
      return r.ok ? "ok" : `${r.code}:${r.reason}:${r.message}`;
    };
    const unsent = vi.fn(async () => Response.json(good));
    const failing = (
      method: "getModelOfType" | "checkAuth" | "classify",
      error: Error,
    ): (() => Promise<ClassifierSelection>) => {
      return async () => {
        const selection = await typesafe();
        return {
          ...selection,
          models: {
            ...selection.models,
            [method]: () => Promise.reject(error),
          },
        };
      };
    };
    for (const method of ["getModelOfType", "checkAuth", "classify"] as const) {
      expect(
        await reasons(
          client(unsent, {
            selection: failing(method, new PiWorkerEndedError(`models.${method}`)),
          }),
        ),
        method,
      ).toBe(
        "KST_CLASSIFIER_UNAVAILABLE:egress-unavailable:Pi stopped before the classifier call finished",
      );
    }
    // Any other rejection of the classify call (a value the port cannot clone, say).
    expect(
      await reasons(
        client(unsent, { selection: failing("classify", new Error("could not clone")) }),
      ),
    ).toBe(
      "KST_CLASSIFIER_UNAVAILABLE:egress-unavailable:the classifier call failed in Pi: could not clone",
    );
    expect(unsent).not.toHaveBeenCalled();
    // A models.json Pi cannot read is still the credential the user can fix.
    expect(
      await reasons(
        client(unsent, { selection: failing("getModelOfType", new Error("bad models")) }),
      ),
    ).toBe(
      "KST_CLASSIFIER_UNAVAILABLE:missing-key:the classifier provider credential could not be read",
    );
  });

  it("refuses over-limit requests before sending", async () => {
    const fetch = vi.fn(async () => Response.json(good));
    const c = client(fetch);
    const options = Object.fromEntries(Array.from({ length: 256 }, (_, i) => [`o${i}`, null]));
    const tooMany = await c.ask({
      state: "s",
      purpose: "t",
      questions: { q: { type: "choice", instructions: "i", criteria: options } },
    });
    expect(tooMany).toMatchObject({ ok: false, reason: "over-limit" });
    const none = await c.ask({
      state: "s",
      purpose: "t",
      questions: { q: { type: "choice", instructions: "i", criteria: {} } },
    });
    expect(none).toMatchObject({ reason: "over-limit" });
    const bigState = await c.ask({ state: "x".repeat(70_000), purpose: "t", questions });
    expect(bigState).toMatchObject({ reason: "over-limit" });
    const small = createClassifierClient({
      selection: typesafe,
      fetch: fetch as typeof globalThis.fetch,
      egressAvailable: true,
      configuration: {
        ...CLASSIFIER_CONFIGURATION,
        maxRequestTokens: 20,
        maxStateAndQuestionTokens: 10_000,
      },
    });
    expect(await small.ask({ state: "s", purpose: "t", questions })).toMatchObject({
      reason: "over-limit",
    });
    expect(await c.ask({ state: "s", purpose: "t", questions: {} })).toMatchObject({
      reason: "over-limit",
    });
    const many = (count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_, i) => [`q${i}`, questions.yes!]));
    expect(
      await c.ask({
        state: "s",
        purpose: "t",
        questions: many(CLASSIFIER_CONFIGURATION.maxQuestionsPerRequest + 1),
      }),
    ).toMatchObject({
      reason: "over-limit",
      message: "the request has 33 questions; a request takes at most 32",
    });
    expect(fetch).not.toHaveBeenCalled();
    // At the limit the request is sent.
    const echo = vi.fn(async (_url: string, init: RequestInit) =>
      Response.json({
        model: good.model,
        usage: good.usage,
        answers: Object.fromEntries(
          Object.keys(JSON.parse(init.body as string).questions).map((id) => [
            id,
            good.answers.yes,
          ]),
        ),
      }),
    );
    expect(
      await client(echo).ask({
        state: "s",
        purpose: "t",
        questions: many(CLASSIFIER_CONFIGURATION.maxQuestionsPerRequest),
      }),
    ).toMatchObject({ ok: true });
    expect(echo).toHaveBeenCalledOnce();
  });

  it("sends by default on a native host", async () => {
    const fetch = vi.fn(async () => Response.json(good));
    const c = createClassifierClient({
      selection: typesafe,
      fetch: fetch as typeof globalThis.fetch,
    });
    expect((await ask(c)).ok).toBe(true);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("logs bodies, status and usage without the key or headers, including failures", async () => {
    const wire: ClassifierWireRecord[] = [];
    const onWire = (record: ClassifierWireRecord) => {
      wire.push(record);
    };
    await ask(client(async () => Response.json(good), { onWire, now: () => new Date(0) }));
    await ask(client(async () => new Response("refused", { status: 401 }), { onWire }));
    await ask(
      client(
        async () => {
          throw new Error("down");
        },
        { onWire },
      ),
    );
    expect(wire).toHaveLength(3);
    expect(Object.keys(wire[0]!).sort()).toEqual([
      "at",
      "purpose",
      "request",
      "response",
      "status",
      "usage",
    ]);
    expect(wire[0]).toMatchObject({
      at: "1970-01-01T00:00:00.000Z",
      purpose: "test",
      status: 200,
      usage: { inputTokens: 40, outputTokens: 3 },
    });
    expect(JSON.parse(wire[0]!.request)).toMatchObject({ model: "jev-1.13.0" });
    expect(wire[1]).toMatchObject({ status: 401, response: "refused", usage: null });
    expect(wire[2]).toMatchObject({ status: null, response: null });
    expect(JSON.stringify(wire)).not.toContain(KEY);
    expect(JSON.stringify(wire).toLowerCase()).not.toContain("authorization");
  });

  it("is unaffected by a failing log hook", async () => {
    const result = await ask(
      client(async () => Response.json(good), {
        onWire: () => {
          throw new Error("disk");
        },
      }),
    );
    expect(result.ok).toBe(true);
  });
});
