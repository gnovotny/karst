// Host client for the classifier models in `CLASSIFIER_MODELS` (TypeSafe's Jev System One, served by several
// providers). Pi supplies the provider's endpoint, wire format and credential (`ModelRuntime.classify`
// over the user's `auth.json`, natively in the Pi Worker through the service's Pi port);
// this client keeps the limits, the answer validation, the wire log and the coded refusals. It runs
// natively and in the browser runtime. At its boundary it returns coded results and never throws: a
// refusal is the single "Classifier unavailable" outcome (KST_CLASSIFIER_UNAVAILABLE) with a closed reason.
import { nodeHostNetworkFacts } from "@karst/os/node";

import type { ClassifierModels } from "./host-types.js";

export const CLASSIFIER_UNAVAILABLE_CODE = "KST_CLASSIFIER_UNAVAILABLE" as const;

export type ClassifierUnavailableReason =
  | "missing-key"
  | "rejected-key"
  | "egress-unavailable"
  | "timeout"
  | "aborted"
  | "http-error"
  | "invalid-response"
  | "over-limit";

/** One classifier model as the client calls it. */
export interface ClassifierModelEntry {
  readonly provider: string;
  /** Pi's catalog id. */
  readonly catalogModel: string;
  /** The id requests name. */
  readonly model: string;
  /** The browser runtime reaches the provider only over the guest network relay. */
  readonly nodeEgress: boolean;
}

/**
 * The classifier models Karst supports. A model is listed after a live run of the classifier evaluation
 * replay (`scripts/classifier-eval.mts replay --live`), since the questions and the tie rule are tuned to
 * the probabilities classifier returns. A provider's first model is its default. Requests name a versioned
 * id where the provider serves one, since an alias makes behaviour irreproducible: Pi's TypeSafe
 * catalog lists only `jev-latest`, and requests name `jev-1.13.0`, which TypeSafe serves, from that
 * entry; Cloudflare Workers AI serves only the alias `typesafe/jev`. On karstbox both use the
 * browser's fetch: OpenRouter through the model bridge, Karst keys at OpenRouter itself.
 */
export const CLASSIFIER_MODELS = Object.freeze([
  { provider: "typesafe", catalogModel: "jev-latest", model: "jev-1.13.0", nodeEgress: true },
  {
    provider: "openrouter",
    catalogModel: "typesafe/jev-1.13",
    model: "typesafe/jev-1.13",
    nodeEgress: false,
  },
  {
    provider: "vercel-ai-gateway",
    catalogModel: "typesafe-ai/jev-1.13.0",
    model: "typesafe-ai/jev-1.13.0",
    nodeEgress: true,
  },
  { provider: "opencode", catalogModel: "jev-1.13", model: "jev-1.13", nodeEgress: true },
  {
    provider: "cloudflare-workers-ai",
    catalogModel: "typesafe/jev",
    model: "typesafe/jev",
    nodeEgress: true,
  },
  // Karst keys: OpenRouter's Jev under the `karst` provider, at OpenRouter's own base URL everywhere.
  {
    provider: "karst",
    catalogModel: "typesafe/jev-1.13",
    model: "typesafe/jev-1.13",
    nodeEgress: false,
  },
] as const satisfies readonly ClassifierModelEntry[]).map((entry) => Object.freeze(entry));
export type ClassifierProvider = (typeof CLASSIFIER_MODELS)[number]["provider"];
export const CLASSIFIER_PROVIDER_IDS: readonly ClassifierProvider[] = Object.freeze([
  ...new Set(CLASSIFIER_MODELS.map((entry) => entry.provider)),
]);
export const DEFAULT_CLASSIFIER_PROVIDER: ClassifierProvider = "typesafe";
/** The longest model id any request names, for request-size estimates made before a model is known. */
const LONGEST_CLASSIFIER_MODEL = CLASSIFIER_MODELS.map((entry) => entry.model).reduce<string>(
  (longest, model) => (model.length > longest.length ? model : longest),
  "",
);

export function isClassifierProvider(value: unknown): value is ClassifierProvider {
  return CLASSIFIER_MODELS.some((entry) => entry.provider === value);
}

/** The supported model `catalogModel` of `provider`, or undefined. */
export function supportedClassifierModel(
  provider: string,
  catalogModel: string,
): (ClassifierModelEntry & { readonly provider: ClassifierProvider }) | undefined {
  return CLASSIFIER_MODELS.find(
    (entry) => entry.provider === provider && entry.catalogModel === catalogModel,
  );
}

/** The provider's default model. */
export function defaultClassifierModel(
  provider: ClassifierProvider,
): ClassifierModelEntry & { readonly provider: ClassifierProvider } {
  return CLASSIFIER_MODELS.find((entry) => entry.provider === provider)!;
}

/** The supported models Pi's catalog lists, with the name it gives each; an unlisted one cannot run. */
export async function supportedClassifierModels(
  models: Pick<ClassifierModels, "getModelOfType">,
): Promise<
  readonly {
    readonly provider: ClassifierProvider;
    readonly id: string;
    readonly name: string;
  }[]
> {
  const listed = await Promise.all(
    CLASSIFIER_MODELS.map(async ({ provider, catalogModel }) => {
      const model = await models.getModelOfType("classifier", provider, catalogModel);
      return model === undefined ? [] : [{ provider, id: catalogModel, name: model.name }];
    }),
  );
  return listed.flat();
}

/** The selected model and Pi's models over the user's credentials. */
export interface ClassifierSelection {
  readonly model: ClassifierModelEntry;
  readonly models: ClassifierModels;
}

/** The request limits, in one place. */
export interface ClassifierConfiguration {
  readonly timeoutMs: number;
  /** Input tokens per request: the smallest context window among `CLASSIFIER_MODELS` (32k on Vercel, OpenCode and Cloudflare). */
  readonly maxRequestTokens: number;
  /** Tokens for the state plus the longest single question. */
  readonly maxStateAndQuestionTokens: number;
  readonly maxQuestionsPerRequest: number;
  readonly maxChoiceOptions: number;
}

export const CLASSIFIER_CONFIGURATION: ClassifierConfiguration = Object.freeze({
  timeoutMs: 30_000,
  maxRequestTokens: 32_000,
  maxStateAndQuestionTokens: 32_000,
  maxQuestionsPerRequest: 32,
  maxChoiceOptions: 255,
});

export type ClassifierChoiceQuestion = {
  readonly type: "choice";
  readonly instructions: string;
  /** Option key to the criterion classifier reads for it; null means the key alone. */
  readonly criteria: Readonly<Record<string, string | null>>;
};
export type ClassifierNoulQuestion = {
  readonly type: "noul";
  readonly instructions: string;
  readonly criteria?: { readonly true: string; readonly false: string };
};
export type ClassifierQuestion = ClassifierChoiceQuestion | ClassifierNoulQuestion;

export type ClassifierChoiceAnswer = {
  readonly type: "choice";
  readonly choice: string;
  readonly confidence: number;
  readonly probabilities: Readonly<Record<string, number>>;
};
export type ClassifierNoulAnswer = { readonly type: "noul"; readonly noul: number };
export type ClassifierAnswer = ClassifierChoiceAnswer | ClassifierNoulAnswer;

export interface ClassifierUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface ClassifierRequest {
  /** The state classifier reads: a string or JSON value. */
  readonly state: unknown;
  readonly questions: Readonly<Record<string, ClassifierQuestion>>;
  /** What the call is for, recorded in the wire log. */
  readonly purpose: string;
  readonly signal?: AbortSignal;
}

export type ClassifierResult =
  | {
      readonly ok: true;
      readonly model: string;
      readonly answers: Readonly<Record<string, ClassifierAnswer>>;
      readonly usage: ClassifierUsage;
    }
  | {
      readonly ok: false;
      readonly code: typeof CLASSIFIER_UNAVAILABLE_CODE;
      readonly reason: ClassifierUnavailableReason;
      readonly message: string;
      /** Metered usage when the provider answered with a readable one. */
      readonly usage?: ClassifierUsage;
    };

/** One call as logged: bodies exactly as sent and received, never headers or the key. */
export interface ClassifierWireRecord {
  readonly at: string;
  readonly purpose: string;
  readonly request: string;
  /** Null when no response arrived. */
  readonly status: number | null;
  readonly response: string | null;
  readonly usage: ClassifierUsage | null;
}

export interface ClassifierClientOptions {
  /**
   * Resolved per call, so a provider change, login or logout takes effect at once. The credential
   * stays inside Pi's request; it is never logged.
   */
  readonly selection: () => ClassifierSelection | Promise<ClassifierSelection>;
  readonly fetch?: typeof globalThis.fetch;
  readonly configuration?: ClassifierConfiguration;
  /** Whether the runtime has the guest network relay (`nodeEgress` providers); defaults to the platform's fact. */
  readonly egressAvailable?: boolean;
  readonly onWire?: (record: ClassifierWireRecord) => void | Promise<void>;
  readonly now?: () => Date;
}

/** A runtime's classifier transport override; omitted fields use the production client's. */
export type ClassifierClientOverridesV1 = Pick<
  ClassifierClientOptions,
  "fetch" | "egressAvailable" | "configuration"
>;

export interface ClassifierClient {
  readonly configuration: ClassifierConfiguration;
  ask(request: ClassifierRequest): Promise<ClassifierResult>;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const encoder = new TextEncoder();

/** A deliberately high token estimate: one token per two UTF-8 bytes. */
export function estimateClassifierTokens(text: string): number {
  return Math.ceil(encoder.encode(text).length / 2);
}

function unavailable(
  reason: ClassifierUnavailableReason,
  message: string,
  usage?: ClassifierUsage,
): ClassifierResult {
  return usage === undefined
    ? { ok: false, code: CLASSIFIER_UNAVAILABLE_CODE, reason, message }
    : { ok: false, code: CLASSIFIER_UNAVAILABLE_CODE, reason, message, usage };
}

/** Why a question set cannot be packed: the state leaves room for none of its questions, or one question fits no request alone. */
export type ClassifierPackRefusal =
  | { readonly unfit: "state"; readonly stateTokens: number }
  | { readonly unfit: "question"; readonly id: string };

/** UTF-8 bytes of a request body beside `state` before its questions: `{"state":…,"model":…,"questions":{}}`. */
function requestBaseBytes(state: unknown): number {
  return encoder.encode(JSON.stringify({ state, model: LONGEST_CLASSIFIER_MODEL, questions: {} }))
    .length;
}

/**
 * The most UTF-8 bytes question `id`'s JSON may take beside `state` and still fit a request of its
 * own (`packClassifierRequests`): within the state-plus-question bound and the whole-request bound.
 * Each counts against `config`'s limits; with both at one value the whole request binds.
 */
export function classifierQuestionRoom(
  config: Pick<ClassifierConfiguration, "maxStateAndQuestionTokens" | "maxRequestTokens">,
  state: unknown,
  id: string,
): number {
  return Math.min(
    2 * (config.maxStateAndQuestionTokens - estimateClassifierTokens(JSON.stringify(state) ?? "")),
    // The body adds `"id":question` inside `questions`.
    2 * config.maxRequestTokens -
      requestBaseBytes(state) -
      encoder.encode(JSON.stringify(id)).length -
      1,
  );
}

/**
 * `questions` in order, packed greedily into requests that each pass `limitViolation`: at most
 * `maxQuestionsPerRequest` questions, every Choice within `maxChoiceOptions`, the state plus each
 * question within `maxStateAndQuestionTokens`, and the whole body within `maxRequestTokens`, with
 * the same estimate. The state is the cause when not even the smallest question fits beside it.
 */
export function packClassifierRequests(
  config: ClassifierConfiguration,
  state: unknown,
  questions: readonly (readonly [string, ClassifierQuestion])[],
): { readonly chunks: readonly string[][] } | ClassifierPackRefusal {
  const stateTokens = estimateClassifierTokens(JSON.stringify(state) ?? "");
  // The body is `{"state":…,"model":…,"questions":{…}}`; each question adds `"id":{…}`, and a comma after the first.
  const base = requestBaseBytes(state);
  const tokens = (bytes: number): number => Math.ceil(bytes / 2);
  const sized = questions.map(([id, question]) => {
    const text = JSON.stringify(question);
    return {
      id,
      question,
      tokens: estimateClassifierTokens(text),
      entry: encoder.encode(`${JSON.stringify(id)}:${text}`).length,
    };
  });
  if (sized.length > 0) {
    const smallest = sized.reduce((least, row) => (row.entry < least.entry ? row : least));
    if (
      stateTokens + smallest.tokens > config.maxStateAndQuestionTokens ||
      tokens(base + smallest.entry) > config.maxRequestTokens
    ) {
      return { unfit: "state", stateTokens };
    }
  }
  const chunks: string[][] = [];
  let body = 0;
  for (const { id, question, tokens: own, entry } of sized) {
    const choices = question.type === "choice" ? Object.keys(question.criteria).length : 1;
    if (
      choices < 1 ||
      choices > config.maxChoiceOptions ||
      stateTokens + own > config.maxStateAndQuestionTokens ||
      tokens(base + entry) > config.maxRequestTokens
    )
      return { unfit: "question", id };
    const last = chunks.at(-1);
    if (
      last !== undefined &&
      last.length < config.maxQuestionsPerRequest &&
      tokens(body + 1 + entry) <= config.maxRequestTokens
    ) {
      last.push(id);
      body += 1 + entry;
    } else {
      chunks.push([id]);
      body = base + entry;
    }
  }
  return { chunks };
}

/** Refusal text for an over-limit request, or undefined when it fits. */
function limitViolation(
  request: ClassifierRequest,
  body: string,
  config: ClassifierConfiguration,
): string | undefined {
  const entries = Object.entries(request.questions);
  if (entries.length === 0) return "a classifier request needs at least one question";
  if (entries.length > config.maxQuestionsPerRequest)
    return `the request has ${entries.length} questions; a request takes at most ${config.maxQuestionsPerRequest}`;
  for (const [id, question] of entries) {
    if (question.type === "choice") {
      const options = Object.keys(question.criteria).length;
      if (options < 1 || options > config.maxChoiceOptions)
        return `question ${id} has ${options} options; a Choice takes 1 to ${config.maxChoiceOptions}`;
    }
  }
  const state = estimateClassifierTokens(JSON.stringify(request.state) ?? "");
  const longest = Math.max(
    ...entries.map(([, question]) => estimateClassifierTokens(JSON.stringify(question))),
  );
  if (state + longest > config.maxStateAndQuestionTokens)
    return `state and the longest question are about ${state + longest} tokens; the limit is ${config.maxStateAndQuestionTokens}`;
  const total = estimateClassifierTokens(body);
  if (total > config.maxRequestTokens)
    return `the request is about ${total} tokens; the limit is ${config.maxRequestTokens}`;
  return undefined;
}

function unit(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= 1;
}

/**
 * Probabilities name exactly the question's options, each in [0, 1].
 * FILE / COMMENT (2026-11-22): the sum is not checked. A sum above 1 can hide a tie from
 * `CLASSIFIER_TIE_RULE` ({a: 0.7, b: 0.6} reads as a clear `a`; scaled to 1 it ties). All 116
 * live Choice answers in the wire logs summed to 1 within 1e-15. Trigger: a wire record whose
 * Choice probabilities sum more than 0.025 from 1; then refuse it as `invalid-response`.
 */
function validProbabilities(
  value: unknown,
  options: readonly string[],
): value is Record<string, number> {
  if (!record(value)) return false;
  const keys = Object.keys(value);
  return (
    keys.length === options.length &&
    options.every((key) => Object.hasOwn(value, key) && unit(value[key]))
  );
}

type PiClassifierResult = Awaited<ReturnType<ClassifierModels["classify"]>>["result"];

/**
 * Pi's question shape is narrower than the System One wire's: there a Choice criterion may be null
 * and a noul's criteria absent. System One APIs forward each question as given, so the classifier's requests
 * keep those forms. Pi's other classifier APIs read Pi's declared shape and
 * treat an empty criterion as absent, so those forms become empty criteria.
 */
const SYSTEM_ONE_APIS: ReadonlySet<string> = new Set([
  "typesafe-system-one",
  "cloudflare-workers-ai-system-one",
]);

function piQuestion(question: ClassifierQuestion, verbatim: boolean): unknown {
  if (question.type === "noul") {
    return verbatim
      ? { ...question, type: "bool" }
      : {
          type: "bool",
          instructions: question.instructions,
          criteria: question.criteria ?? { true: "", false: "" },
        };
  }
  return verbatim
    ? question
    : {
        ...question,
        criteria: Object.fromEntries(
          Object.entries(question.criteria).map(([key, text]) => [key, text ?? ""]),
        ),
      };
}

/** Check Pi's parsed answers against the questions asked; returns answers or the refusal text. */
function validAnswers(
  result: PiClassifierResult,
  request: ClassifierRequest,
): Record<string, ClassifierAnswer> | string {
  const given = result.answers;
  const answers: Record<string, ClassifierAnswer> = {};
  for (const [id, question] of Object.entries(request.questions)) {
    const answer = Object.hasOwn(given, id) ? given[id] : undefined;
    if (answer === undefined) return `the classifier returned no answer for ${id}`;
    if (question.type === "noul") {
      if (answer.type !== "bool" || !unit(answer.probability))
        return `the classifier returned an invalid noul answer for ${id}`;
      answers[id] = { type: "noul", noul: answer.probability };
      continue;
    }
    if (answer.type !== "choice")
      return `the classifier returned an answer of the wrong type for ${id}`;
    const { choice, confidence, probabilities } = answer;
    if (
      !Object.hasOwn(question.criteria, choice) ||
      !unit(confidence) ||
      !validProbabilities(probabilities, Object.keys(question.criteria))
    )
      return `the classifier returned an invalid choice answer for ${id}`;
    answers[id] = { type: "choice", choice, confidence, probabilities };
  }
  return answers;
}

function usageOf(result: PiClassifierResult): ClassifierUsage | undefined {
  return result.usage === undefined
    ? undefined
    : { inputTokens: result.usage.input, outputTokens: result.usage.output };
}

/**
 * A Pi call that rejected (natively a Pi Worker request): the Worker ended (`pi-worker-ended`), a
 * value could not cross its port, or Pi failed outside `classify`'s own result. Pi did not answer,
 * so this is `egress-unavailable`, never a missing credential.
 */
function piCallFailed(error: unknown): ClassifierResult {
  const ended = (error as { code?: unknown } | null)?.code === "pi-worker-ended";
  return unavailable(
    "egress-unavailable",
    ended
      ? "Pi stopped before the classifier call finished"
      : `the classifier call failed in Pi: ${error instanceof Error ? error.message : String(error)}`,
  );
}

export function createClassifierClient(options: ClassifierClientOptions): ClassifierClient {
  const config = options.configuration ?? CLASSIFIER_CONFIGURATION;
  const now = options.now ?? (() => new Date());

  async function ask(request: ClassifierRequest): Promise<ClassifierResult> {
    const callerSignal = request.signal;
    if (callerSignal?.aborted)
      return unavailable("aborted", "the classifier request was cancelled");
    let selection: ClassifierSelection;
    let catalog: Awaited<ReturnType<ClassifierModels["getModelOfType"]>> | undefined;
    try {
      selection = await options.selection();
    } catch {
      return unavailable("missing-key", "the classifier provider credential could not be read");
    }
    try {
      catalog = await selection.models.getModelOfType(
        "classifier",
        selection.model.provider,
        selection.model.catalogModel,
      );
      if (
        catalog !== undefined &&
        (await selection.models.checkAuth(selection.model.provider)) === undefined
      )
        catalog = undefined;
    } catch (error) {
      // Pi could not be asked (its Worker ended): not a credential the user can fix.
      if ((error as { code?: unknown } | null)?.code === "pi-worker-ended")
        return piCallFailed(error);
      return unavailable("missing-key", "the classifier provider credential could not be read");
    }
    const entry = selection.model;
    const { provider } = entry;
    if (catalog === undefined)
      return unavailable(
        "missing-key",
        `no ${provider} credential is configured in Pi; sign in to ${provider} in Studio settings`,
      );
    if (callerSignal?.aborted)
      return unavailable("aborted", "the classifier request was cancelled");
    // Checked after the credential, so a runtime with neither reports the credential the user can fix first.
    if (entry.nodeEgress && !(options.egressAvailable ?? nodeHostNetworkFacts.nodeEgress))
      return unavailable(
        "egress-unavailable",
        `this runtime has no guest network relay, so ${provider} is unreachable`,
      );

    let body: string;
    try {
      body = JSON.stringify({
        state: request.state,
        model: entry.model,
        questions: request.questions,
      });
    } catch {
      return unavailable("over-limit", "the classifier request is not serializable");
    }
    const violation = limitViolation(request, body, config);
    if (violation !== undefined) return unavailable("over-limit", violation);

    const controller = new AbortController();
    const abort = () => controller.abort();
    callerSignal?.addEventListener("abort", abort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, config.timeoutMs);
    try {
      const verbatim = SYSTEM_ONE_APIS.has(catalog.api);
      const context = {
        state: request.state,
        questions: Object.fromEntries(
          Object.entries(request.questions).map(([id, question]) => [
            id,
            piQuestion(question, verbatim),
          ]),
        ),
      };
      // Pi's one request, as sent and answered; headers carry the credential and are never kept.
      let classified: Awaited<ReturnType<ClassifierModels["classify"]>>;
      try {
        classified = await selection.models.classify({ ...catalog, id: entry.model }, context, {
          ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
          maxRetries: 0,
          signal: controller.signal,
        });
      } catch (error) {
        if (timedOut)
          return unavailable(
            "timeout",
            `the classifier did not answer within ${config.timeoutMs} ms`,
          );
        if (callerSignal?.aborted)
          return unavailable("aborted", "the classifier request was cancelled");
        return piCallFailed(error);
      }
      const { result, exchange } = classified;
      const sent = exchange.requested ? (exchange.sent ?? body) : null;
      const { status, response: responseBody } = exchange;
      const usage = usageOf(result);
      try {
        await options.onWire?.({
          at: now().toISOString(),
          purpose: request.purpose,
          request: sent ?? body,
          status,
          response: responseBody,
          usage: usage ?? null,
        });
      } catch {
        // A failing log hook must not change the call's outcome.
      }
      if (result.stopReason !== "stop") {
        if (timedOut)
          return unavailable(
            "timeout",
            `the classifier did not answer within ${config.timeoutMs} ms`,
          );
        if (callerSignal?.aborted)
          return unavailable("aborted", "the classifier request was cancelled");
        // Pi fails before sending only while resolving the credential.
        if (sent === null)
          return unavailable("missing-key", `Pi could not resolve the ${provider} credential`);
        if (status === null)
          return unavailable("egress-unavailable", `${provider} could not be reached`);
        if (status === 401)
          return unavailable("rejected-key", `${provider} rejected the credential (HTTP 401)`);
        if (status < 200 || status > 299)
          return unavailable("http-error", `classifier request failed (HTTP ${String(status)})`);
        return unavailable(
          "invalid-response",
          `the classifier returned an invalid response: ${result.errorMessage ?? "unreadable"}`,
          usage,
        );
      }
      if (usage === undefined)
        return unavailable("invalid-response", "the classifier returned no token usage");
      const answers = validAnswers(result, request);
      if (typeof answers === "string") return unavailable("invalid-response", answers, usage);
      return { ok: true, model: entry.model, answers, usage };
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", abort);
    }
  }

  return Object.freeze({ configuration: config, ask });
}
