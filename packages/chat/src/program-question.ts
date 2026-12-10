// One codec and gateway adapter for Helm forms and named application mounts.
import { decodeOperationResult, encodeOperationResult } from "@karst/server-operation";
import type { HelmProgramQuestion } from "./protocol";

export type QuestionSubmitResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly issues: readonly {
        readonly path: readonly (string | number)[];
        readonly expected: string;
      }[];
    };
export interface QuestionDiagnostic {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message?: string;
  readonly repair: { readonly id: string; readonly params?: Readonly<Record<string, unknown>> };
}
/**
 * The answer route of one question. `submit` answers either kind: a program question with its form's
 * value, a `choices` question with its answers. `cancel` and `fail` are a program question's,
 * `skip` ("Use your defaults") a `choices` question's; the service refuses the others.
 */
export interface QuestionChannel {
  submit(questionId: string, mountId: string, value: unknown): Promise<QuestionSubmitResult>;
  cancel(questionId: string, mountId: string): Promise<void>;
  fail(questionId: string, mountId: string, diagnostic: QuestionDiagnostic): Promise<void>;
  skip(questionId: string, mountId: string): Promise<void>;
}

export class QuestionClosedError extends Error {
  constructor() {
    super("KST_QUESTION_CLOSED: this question has already resolved");
  }
}

export function createQuestionChannel(options: {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly clientId: () => string | null;
}): QuestionChannel {
  async function post(
    questionId: string,
    action: string,
    body: object,
  ): Promise<Record<string, unknown>> {
    const clientId = options.clientId();
    if (clientId === null) throw new Error("This page has no project client identity.");
    const response = await options.fetch(
      `/__karst/program/questions/${encodeURIComponent(questionId)}/${action}`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-karst-project-client": clientId },
        body: JSON.stringify(body),
        cache: "no-store",
      },
    );
    const answer: unknown = await response.json();
    if (answer === null || typeof answer !== "object" || Array.isArray(answer))
      throw new TypeError("Invalid question response");
    const row = answer as Record<string, unknown>;
    const diagnostic = row.diagnostic as { code?: string; message?: string } | undefined;
    if (row.closed === true || diagnostic?.code === "KST_QUESTION_CLOSED")
      throw new QuestionClosedError();
    if (!response.ok || diagnostic !== undefined)
      throw new Error(diagnostic?.message ?? `Question request failed: HTTP ${response.status}`);
    return row;
  }
  return {
    async submit(questionId, mountId, value) {
      const encoded = encodeOperationResult(value);
      if (!encoded.ok)
        return {
          ok: false,
          issues: [{ path: encoded.failure.path ?? [], expected: "codec-transportable data" }],
        };
      const row = await post(questionId, "submit", { mountId, encodedValue: encoded.encoded });
      if (row.ok === true) return { ok: true };
      if (row.ok !== false || !Array.isArray(row.issues))
        throw new TypeError("Invalid question submission response");
      const issues = row.issues.map((issue: unknown) => {
        if (issue === null || typeof issue !== "object")
          throw new TypeError("Invalid question issue");
        const item = issue as Record<string, unknown>;
        if (
          !Array.isArray(item.path) ||
          !item.path.every((part) => typeof part === "string" || Number.isSafeInteger(part)) ||
          typeof item.expected !== "string"
        )
          throw new TypeError("Invalid question issue");
        return { path: item.path as (string | number)[], expected: item.expected };
      });
      return { ok: false, issues };
    },
    async cancel(questionId, mountId) {
      await post(questionId, "cancel", { mountId });
    },
    async fail(questionId, mountId, diagnostic) {
      await post(questionId, "fail", { mountId, diagnostic });
    },
    async skip(questionId, mountId) {
      await post(questionId, "skip", { mountId });
    },
  };
}

/** The value codec bytes `encoded` hold (`encodeOperationResult`); throws on bytes that are not codec data. */
export function decodeQuestionValue(encoded: string): unknown {
  const decoded = decodeOperationResult(encoded);
  if (!decoded.ok) throw new TypeError("The codec bytes do not decode");
  return decoded.value;
}

export function questionPageChannel(): QuestionChannel {
  return createQuestionChannel({
    fetch: (url, init) => globalThis.fetch(url, init),
    clientId: () =>
      typeof document === "undefined"
        ? null
        : document.documentElement.getAttribute("data-project-client"),
  });
}

/** A new adapter per mount gives each question copy its own failure identity. */
export function createQuestionMount(
  question: HelmProgramQuestion,
  channel: QuestionChannel,
  callbacks: {
    readonly closed: () => void;
    readonly failed: (message: string) => void;
  },
) {
  const mountId = crypto.randomUUID();
  const decoded = decodeOperationResult(question.propsEncoded);
  if (
    !decoded.ok ||
    decoded.value === null ||
    typeof decoded.value !== "object" ||
    Array.isArray(decoded.value)
  ) {
    throw new TypeError("Invalid question props");
  }
  let reported = false;
  const failure = (error: unknown): void => {
    if (error instanceof QuestionClosedError) callbacks.closed();
    else callbacks.failed(error instanceof Error ? error.message : String(error));
  };
  return {
    props: {
      ...decoded.value,
      async submit(value: unknown): Promise<QuestionSubmitResult> {
        try {
          const answer = await channel.submit(question.questionId, mountId, value);
          if (answer.ok) callbacks.closed();
          return answer;
        } catch (error) {
          failure(error);
          throw error;
        }
      },
      cancel(): void {
        void channel.cancel(question.questionId, mountId).then(callbacks.closed, failure);
      },
    },
    status(status: {
      readonly phase: string;
      readonly error: readonly QuestionDiagnostic[] | null;
    }): void {
      if (reported || status.phase !== "stopped" || !status.error?.length) return;
      reported = true;
      void channel
        .fail(question.questionId, mountId, status.error[0]!)
        .then(callbacks.closed, failure);
    },
  };
}
