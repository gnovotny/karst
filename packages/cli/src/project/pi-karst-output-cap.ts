// An output cap for the re-run of a `karst` request OpenRouter refused for an output cap the key
// could not afford (`karstOutputCapRetry`): the service re-runs it (`karst_retry`), and this
// lowers that request's cap so the same key can pay for it. Only the re-run's own request, Pi's
// own retries of it included: its context ends with the retry's hidden message and it asks the
// failed reply's model. The first request of any other shape drops the cap, so a re-run that
// never came (a stop, a refusal, a switch to another key) leaves no later prompt capped.
import {
  KARST_PROVIDER_ID,
  KARST_RETRY_CUSTOM_TYPE,
  karstOutputCapRetry,
} from "@karst/project-service/agent-provider";

// pi-ai's output cap: `max_tokens` for Messages; `max_completion_tokens` for Chat Completions on
// OpenRouter, or `max_tokens` where a model's compat says so. No `karst` model uses a thinking
// budget (`budget_tokens`), which would have to stay below the cap.
const OUTPUT_CAP_FIELDS = ["max_tokens", "max_completion_tokens"] as const;

export class PiKarstOutputCap {
  #pending: { readonly cap: number; readonly model: string | undefined } | undefined;
  #retrying = false;

  /** An assistant message's end: a `karst` reply refused for an affordable output cap sets it. */
  observe(message: {
    readonly role: string;
    readonly provider?: string;
    readonly model?: string;
    readonly stopReason?: string;
    readonly errorMessage?: string;
  }): void {
    if (
      message.role !== "assistant" ||
      message.provider !== KARST_PROVIDER_ID ||
      message.stopReason !== "error"
    )
      return;
    const cap = karstOutputCapRetry(message.errorMessage ?? "");
    if (cap !== undefined) this.#pending = { cap, model: message.model };
  }

  /** Pi's agent messages for the request about to be built (`context_with_system`). */
  context(messages: readonly unknown[]): void {
    const last = messages.at(-1) as { readonly role?: unknown; readonly customType?: unknown };
    this.#retrying = last?.role === "custom" && last.customType === KARST_RETRY_CUSTOM_TYPE;
  }

  /**
   * The payload of a request on `model` with its output cap lowered, when it is the re-run's;
   * else `payload`. The cap stays for Pi's retries of the re-run; any other request drops it.
   */
  apply(
    payload: unknown,
    model: { readonly provider?: string; readonly id?: string } | undefined,
  ): unknown {
    const pending = this.#pending;
    if (
      pending === undefined ||
      !this.#retrying ||
      model?.provider !== KARST_PROVIDER_ID ||
      model.id !== pending.model
    ) {
      this.#pending = undefined;
      return payload;
    }
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return payload;
    const fields = payload as Record<string, unknown>;
    let lowered: Record<string, unknown> | undefined;
    for (const field of OUTPUT_CAP_FIELDS) {
      const value = fields[field];
      if (typeof value === "number" && value > pending.cap)
        (lowered ??= { ...fields })[field] = pending.cap;
    }
    return lowered ?? payload;
  }
}
