/**
 * Test-only sanitized scripted-run receipt. Public function-call ids/names, argument hashes or
 * bounded public arguments, structured tool results, and accepted/browser facts.
 * Strips credentials, socket paths, attachment/session/WAL/project/invocation/operation
 * ids, `_meta`, and provider-secret keys. Rejects remaining secret strings, private
 * Karst ids, and raw Pi NDJSON. Public function-call ids are allowed.
 */
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

import { SCRIPTED_PI_RESPONSES_API_KEY } from "./scripted-pi-responses-provider.js";

const SMALL_ARGUMENTS_UTF8_BYTES = 512;
const PROVIDER_SECRET_NAMES = Object.freeze([
  "AI_GATEWAY_API_KEY",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_OAUTH_TOKEN",
  "DEEPSEEK_API_KEY",
  "FIREWORKS_API_KEY",
  "GEMINI_API_KEY",
  "GROQ_API_KEY",
  "MISTRAL_API_KEY",
  "OPENAI_API_KEY",
  "OPENROUTER_API_KEY",
  "TOGETHER_API_KEY",
  "XAI_API_KEY",
] as const);

const PRIVATE_KEYS = new Set<string>([
  "_meta",
  "credential",
  "credentials",
  "socketPath",
  "socketsDirectory",
  "attachmentId",
  "sessionId",
  "walEpoch",
  "projectId",
  "normalizedProjectId",
  "invocationId",
  "operationId",
  ...PROVIDER_SECRET_NAMES,
]);

const PRIVATE_TEXT =
  /ati1_|paa1_|npr2_b3:|(?:session|epoch):[A-Za-z0-9_-]+|io\.karst\/invocation|one-use-credential|(?:^|\n)data:\s*\{|"jsonrpc"\s*:\s*"2\.0"|agent\.sock|(?:^|[\\/])[^\s"]+\.sock\b/u;

/** Serialized Pi JSONL/NDJSON event text, not a structured object that merely has a type field. */
const RAW_PI_NDJSON_TEXT =
  /\{[^\n]*"type"\s*:\s*"(?:tool_execution_(?:start|end)|message_(?:start|update|end)|turn_(?:start|end)|agent_(?:start|end))"/u;

const EMBEDDED_PRIVATE_IDENTITY =
  /(?:^|[^A-Za-z0-9_])"?(?:attachmentId|sessionId|walEpoch|projectId|normalizedProjectId|invocationId|operationId|socketPath|socketsDirectory|socket)"?\s*[:=]/u;

const SCRIPTED_PI_RESPONSES_RECEIPT_SCHEMA = "karst.t5.replace-pi-receipt/1" as const;

export class ScriptedPiResponsesReceiptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScriptedPiResponsesReceiptError";
  }
}

interface ScriptedPiResponsesReceiptCall {
  readonly id: string;
  readonly callId: string;
  readonly name: string;
  readonly arguments: unknown;
  readonly result: unknown;
}

interface ScriptedPiResponsesReceipt {
  readonly schema: typeof SCRIPTED_PI_RESPONSES_RECEIPT_SCHEMA;
  readonly release: {
    readonly version: string;
    readonly archiveIntegrity: string;
  };
  readonly pi: {
    readonly harness: "pi";
    readonly model: string;
    readonly reasoning: "low";
  };
  readonly advertisedTools: readonly { readonly type: string; readonly name: string }[];
  readonly calls: readonly ScriptedPiResponsesReceiptCall[];
  readonly accepted: unknown;
  readonly browser: unknown;
  readonly lostResponse: unknown;
}

function assertPublicText(value: string, at: string): void {
  if (
    PRIVATE_TEXT.test(value) ||
    RAW_PI_NDJSON_TEXT.test(value) ||
    EMBEDDED_PRIVATE_IDENTITY.test(value) ||
    value.includes(SCRIPTED_PI_RESPONSES_API_KEY)
  ) {
    throw new ScriptedPiResponsesReceiptError(`${at} contains private or secret material`);
  }
  for (const name of PROVIDER_SECRET_NAMES) {
    if (value.includes(name)) {
      throw new ScriptedPiResponsesReceiptError(`${at} contains provider secret ${name}`);
    }
  }
}

function asJson(value: unknown, at: string): unknown {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    throw new ScriptedPiResponsesReceiptError(`${at} is not JSON data`);
  }
}

function sanitizeNode(value: unknown, at: string): unknown {
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") {
    assertPublicText(value, at);
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => sanitizeNode(item, `${at}[${index}]`));
  }
  if (typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (PRIVATE_KEYS.has(key)) continue;
      output[key] = sanitizeNode(child, `${at}.${key}`);
    }
    return output;
  }
  throw new ScriptedPiResponsesReceiptError(`${at} is not JSON data`);
}

export function sanitizePublicJson(value: unknown, at = "value"): unknown {
  return sanitizeNode(asJson(value, at), at);
}

/** Attach fulfillment and rejection handlers immediately so the waiter can observe both. */
export function settlePending<T>(pending: Promise<T>): {
  readonly promise: Promise<T>;
  isSettled(): boolean;
} {
  let settled = false;
  const promise = pending.then(
    (value) => {
      settled = true;
      return value;
    },
    (error: unknown) => {
      settled = true;
      throw error;
    },
  );
  void promise.catch(() => undefined);
  return {
    promise,
    isSettled() {
      return settled;
    },
  };
}

function sha256Utf8(text: string): string {
  return `sha256-${createHash("sha256").update(text).digest("hex")}`;
}

function boundedSourceEditArguments(args: Readonly<Record<string, unknown>>): unknown {
  const files = args.files;
  if (!Array.isArray(files)) return { files: "invalid" };
  return {
    ...(args.mode === undefined ? {} : { mode: args.mode }),
    files: files.map((file) => {
      if (file === null || typeof file !== "object" || Array.isArray(file)) return file;
      const row = file as Record<string, unknown>;
      if (row.kind === "replace") {
        return {
          kind: "replace",
          path: row.path,
          replacementCount: Array.isArray(row.replacements) ? row.replacements.length : 0,
        };
      }
      if (row.kind === "write") {
        return {
          kind: "write",
          path: row.path,
          sourceUtf8Bytes: typeof row.source === "string" ? Buffer.byteLength(row.source) : 0,
        };
      }
      return { kind: row.kind, path: row.path };
    }),
  };
}

export function publicCallArguments(
  name: string,
  args: Readonly<Record<string, unknown>>,
): unknown {
  const json = JSON.stringify(args);
  if (Buffer.byteLength(json) <= SMALL_ARGUMENTS_UTF8_BYTES) {
    return sanitizePublicJson(args, `${name}.arguments`);
  }
  return Object.freeze({
    hash: sha256Utf8(json),
    utf8Bytes: Buffer.byteLength(json),
    summary: sanitizePublicJson(
      name === "source_edit" ? boundedSourceEditArguments(args) : { name },
      `${name}.arguments`,
    ),
  });
}

export function buildScriptedPiResponsesReceipt(input: {
  readonly release: ScriptedPiResponsesReceipt["release"];
  readonly model: string;
  readonly advertisedTools: ScriptedPiResponsesReceipt["advertisedTools"];
  readonly calls: readonly {
    readonly id: string;
    readonly callId: string;
    readonly name: string;
    readonly arguments: Readonly<Record<string, unknown>>;
    readonly result: Readonly<Record<string, unknown>>;
  }[];
  readonly accepted: unknown;
  readonly browser: unknown;
  readonly lostResponse: unknown;
}): ScriptedPiResponsesReceipt {
  const receipt = Object.freeze({
    schema: SCRIPTED_PI_RESPONSES_RECEIPT_SCHEMA,
    release: Object.freeze({ ...input.release }),
    pi: Object.freeze({
      harness: "pi" as const,
      model: input.model,
      reasoning: "low" as const,
    }),
    advertisedTools: Object.freeze(input.advertisedTools.map((tool) => Object.freeze({ ...tool }))),
    calls: Object.freeze(
      input.calls.map((call) =>
        Object.freeze({
          id: call.id,
          callId: call.callId,
          name: call.name,
          arguments: publicCallArguments(call.name, call.arguments),
          result: sanitizePublicJson(call.result, `${call.name}.result`),
        }),
      ),
    ),
    accepted: sanitizePublicJson(input.accepted, "accepted"),
    browser: sanitizePublicJson(input.browser, "browser"),
    lostResponse: sanitizePublicJson(input.lostResponse, "lostResponse"),
  });
  assertPublicText(JSON.stringify(receipt), "receipt");
  return receipt;
}

function resolveScriptedPiResponsesReceiptPath(
  repositoryRoot: string,
  value: string | undefined,
): string | undefined {
  if (value === undefined || value.trim().length === 0) return undefined;
  if (!isAbsolute(value)) {
    throw new ScriptedPiResponsesReceiptError("KARST_T5_RECEIPT_PATH must be an absolute path");
  }
  const resolved = resolve(value);
  const repo = resolve(repositoryRoot);
  const relativePath = relative(repo, resolved);
  if (relativePath === "" || !relativePath.startsWith("..")) {
    throw new ScriptedPiResponsesReceiptError(
      "KARST_T5_RECEIPT_PATH must be outside the repository",
    );
  }
  return resolved;
}

export async function writeScriptedPiResponsesReceipt(
  repositoryRoot: string,
  receipt: ScriptedPiResponsesReceipt,
  value = process.env.KARST_T5_RECEIPT_PATH,
): Promise<string | undefined> {
  const path = resolveScriptedPiResponsesReceiptPath(repositoryRoot, value);
  if (path === undefined) return undefined;
  await writeFile(path, `${JSON.stringify(receipt, null, 2)}\n`);
  return path;
}
