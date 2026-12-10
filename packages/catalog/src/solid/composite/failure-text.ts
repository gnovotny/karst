import { readableLabel } from "../../readable-label";

/**
 * What a failed call's error may say to the person using the app. `ErrorState` (a failed read) and
 * `actionErrorText` (a failed write) both classify through `failureKind`, so a read and a write word
 * one failure alike. It imports nothing of Karst's client runtime, which an export runs without:
 * it reads the runtime's failure shapes from own data properties.
 *
 * - `answer`: a server function's deliberate thrown answer. Inside Karst it is coded
 *   KST_UNCAUGHT_THROW and its message is the thrown message (`A due date is required for tasks.`);
 *   a text led by `KST_UNCAUGHT_THROW: ` or a name (`Error: `) is read past them; a managed read that failed
 *   on it throws an object coded as it, naming it as `causeCode` and `causeMessage` (a system
 *   cause, as `causeCode` of a KST_QUERY_PRODUCER_INVARIANT_BROKEN object), which Solid wraps in a `StatusError` as its `cause` when the errored read is
 *   read again outside a boundary. The text is the thrown message alone; one that names a native
 *   code fault (`TypeError: ...`, also after `Error: `, as `throw new Error(String(e))` gives) is no
 *   answer. An export sends the same throw coded KST_UNCAUGHT_THROW with the thrown message alone
 *   (`markAuthoredThrow` in `karst/db`), and Solid's production server sends any other throw as
 *   `Error("Internal Server Error")`, a code fault.
 * - `no-answer`: KST_SERVER_OPERATION_OUTCOME_UNKNOWN, a request that got no answer (inside Karst,
 *   and from an export's client after its read retries or a write's failed request), or Solid's
 *   "Server function call failed with status 502|503|504": a gateway that got no answer.
 * - `unreachable`: KST_SERVER_TRANSPORT_UNAVAILABLE, a request refused before the server took it.
 * - `server-failed`: Solid's "Server function call failed with status 5xx" for another 5xx, a
 *   response no server function made, so the call may have run.
 * - `refusal`: a refusal the person can act on, as one plain sentence from its params
 *   (`refusalText`), and Solid's version-skew failure.
 * - `own`: an uncoded plain `Error` or a string the app's own code threw, such as a template's "It's
 *   full, so nothing was saved.", unless it names a code fault, its `cause` chain holds a code fault
 *   (a native `TypeError` and the like, or a coded system fault), or it is one of Solid's own
 *   messages (`SOLID_FAULT`, Solid's "Internal Server Error" included).
 * - `fault`: anything else. Another code's text is written for the model; a code fault's means
 *   nothing to the person. A text led by a `KST_` code counts as that code.
 */
type FailureKind =
  | { readonly kind: "answer" | "own" | "refusal"; readonly text: string }
  | { readonly kind: "no-answer" | "unreachable" | "server-failed" | "fault" };

const CODE = /^KST_[A-Z0-9_]+$/u;
const LEADING_CODE = /^(KST_[A-Z0-9_]+)\b/u;
/** A thrown Error's `name: message` display, as Karst's server renders it. */
const NAMED_DISPLAY = /^((?:[A-Za-z_$][\w$]*)?Error)(?:: ([\s\S]*))?$/u;
const CODE_FAULT_NAMES = new Set([
  "TypeError",
  "ReferenceError",
  "RangeError",
  "SyntaxError",
  "EvalError",
  "URIError",
  "AggregateError",
  "InternalError",
]);
/** Solid's server-functions client (`client.js`) on a response no server function made. */
const SOLID_STATUS = /^Server function call failed with status (\d{3})$/u;
const SOLID_VERSION_SKEW =
  "Server function is not part of the deployment that answered (version skew or removed function)";
/**
 * The other messages Solid's server-functions client throws to a caller: a misused API, arguments it
 * cannot send (the `enableRichArguments()` hint) or a response it cannot read; and the message its
 * production server sends for a throw not marked safe. All are code faults.
 */
const SOLID_FAULT =
  /^(?:Internal Server Error$|Server function |Malformed server function stream\.$|missing body$|prepareRequest |invoke[:']|`[^`]*` is not an invocation option|\S+ expects a server function reference|serverFunctionUrl|registerServerReference |Bound arguments in an action url|Arguments in a server function url)/u;
/** How far `failureKind` follows a `cause` chain. */
const CAUSE_DEPTH = 8;

/** An own data property's value: no getter or Proxy trap of the error runs. */
function own(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
  } catch {
    return undefined;
  }
}

type Coded = { readonly code: string; readonly text: string; readonly source?: unknown };

/**
 * The code and message (less a leading `CODE: `) of a coded error, with the error as the `source`
 * of its params; a managed read's by its cause, whose params it does not carry.
 */
function codedOf(value: unknown): Coded | undefined {
  const code = own(value, "code");
  if (typeof code !== "string" || !CODE.test(code)) return undefined;
  // A managed read's failure: the system KST_QUERY_PRODUCER_INVARIANT_BROKEN naming its cause, or
  // a user-fault cause under its own code.
  const params = own(own(value, "repair"), "params");
  const causeCode = own(params, "causeCode");
  if (
    typeof causeCode === "string" &&
    CODE.test(causeCode) &&
    (code === "KST_QUERY_PRODUCER_INVARIANT_BROKEN" || causeCode === code)
  ) {
    const causeMessage = own(params, "causeMessage");
    return { code: causeCode, text: typeof causeMessage === "string" ? causeMessage : "" };
  }
  const message = own(value, "message");
  const text =
    typeof message !== "string" || message === code
      ? ""
      : message.startsWith(`${code}: `)
        ? message.slice(code.length + 2)
        : message;
  return { code, text, source: value };
}

/** Whether a display names a native code fault, also behind `Error: ` prefixes. */
function namesCodeFault(display: string): boolean {
  let text = display.trim();
  for (let named = NAMED_DISPLAY.exec(text); named !== null; named = NAMED_DISPLAY.exec(text)) {
    if (CODE_FAULT_NAMES.has(named[1]!)) return true;
    text = (named[2] ?? "").trim();
  }
  return false;
}

/** A thrown answer's display as the person reads it: the message without the Error's names. */
function answerText(display: string): string | undefined {
  if (namesCodeFault(display)) return undefined;
  let text = display.trim();
  for (let named = NAMED_DISPLAY.exec(text); named !== null; named = NAMED_DISPLAY.exec(text))
    text = (named[2] ?? "").trim();
  return text === "" || LEADING_CODE.test(text) ? undefined : text;
}

/** Whether `error`'s `cause` chain holds a native code fault or a coded system fault. */
function causeHoldsFault(error: unknown): boolean {
  let cause = own(error, "cause");
  for (let depth = 0; depth < CAUSE_DEPTH && cause !== undefined; depth += 1) {
    if (cause instanceof Error && CODE_FAULT_NAMES.has(cause.name)) return true;
    const code = own(cause, "code");
    if (typeof code === "string" && CODE.test(code) && own(cause, "fault") === "system")
      return true;
    cause = own(cause, "cause");
  }
  return false;
}

function failureKind(error: unknown): FailureKind {
  const coded = codedOf(error) ?? codedOf(own(error, "cause"));
  if (coded !== undefined) return codeKind(coded);
  const message =
    typeof error === "string"
      ? error
      : error instanceof Error && error.name === "Error"
        ? own(error, "message")
        : undefined;
  if (typeof message !== "string" || message.trim() === "") return { kind: "fault" };
  const text = message.trim();
  const status = SOLID_STATUS.exec(text);
  if (status !== null) {
    const code = Number(status[1]);
    return code === 502 || code === 503 || code === 504
      ? { kind: "no-answer" }
      : code >= 500
        ? { kind: "server-failed" }
        : { kind: "fault" };
  }
  if (text === SOLID_VERSION_SKEW)
    return { kind: "refusal", text: "The app was updated; reload the page and try again." };
  const leading = LEADING_CODE.exec(text);
  if (leading !== null) return codeKind({ code: leading[1]!, text: "" });
  if (SOLID_FAULT.test(text) || namesCodeFault(text) || causeHoldsFault(error))
    return { kind: "fault" };
  return { kind: "own", text };
}

function codeKind(coded: Coded): FailureKind {
  switch (coded.code) {
    case "KST_SERVER_OPERATION_OUTCOME_UNKNOWN":
      return { kind: "no-answer" };
    case "KST_SERVER_TRANSPORT_UNAVAILABLE":
      return { kind: "unreachable" };
    case "KST_UNCAUGHT_THROW": {
      const answer = answerText(coded.text);
      return answer === undefined ? { kind: "fault" } : { kind: "answer", text: answer };
    }
    default: {
      const text = refusalText(coded.code, coded.source);
      return text === undefined ? { kind: "fault" } : { kind: "refusal", text };
    }
  }
}

/** `readableLabel` inside a sentence: "email", "due date", "page URL". */
function inlineLabel(field: string): string {
  const label = readableLabel(field);
  const first = label.split(" ")[0]!;
  return /^\p{Lu}[\p{Lu}\p{N}]+s?$/u.test(first) ? label : label[0]!.toLowerCase() + label.slice(1);
}

/**
 * One plain sentence for a refusal the person can act on, from the params Karst's client runtime
 * gives (`params`) or an export's error carries (`repair.params`), and a storage refusal's
 * `reason`. Undefined for any other code, whose text is written for the model.
 */
function refusalText(code: string, source: unknown): string | undefined {
  const params = own(source, "params") ?? own(own(source, "repair"), "params");
  const param = (key: string): unknown => own(params, key);
  const reason = own(source, "reason") ?? param("reason");
  switch (code) {
    case "KST_NO_SIGNED_IN_USER":
      return "No one is signed in.";
    case "KST_UNIQUE_FIELD_CONFLICT": {
      const field = param("field");
      return typeof field === "string" && field !== ""
        ? `Another record already has this ${inlineLabel(field)}.`
        : "Another record already has this value.";
    }
    case "KST_REFERENCE_CONSTRAINT_VIOLATED":
      return reason === "restrict-delete"
        ? "Other records still link to this one."
        : reason === "missing-target"
          ? "The linked record no longer exists."
          : undefined;
    case "KST_WRITE_TARGET_STALE":
      return "This record was changed or deleted; reload and try again.";
    case "KST_STORAGE_QUOTA_EXCEEDED":
      return reason === "over-max"
        ? "The file is too large."
        : reason === "over-quota" || reason === "totalBytes" || reason === "objectCount"
          ? "Storage is full."
          : "The file is too large, or storage is full.";
    case "KST_UPLOAD_CONTENT_TYPE_NOT_ALLOWED":
      return "This file type is not allowed.";
    case "KST_UPLOAD_DANGEROUS_CONTENT":
      return "This file is not allowed.";
    case "KST_UPLOAD_PENDING_LIMIT_EXCEEDED":
      return "Too many uploads are waiting to be saved.";
    default:
      return undefined;
  }
}

/**
 * The line `ErrorState` shows under its title for a failed read: a server function's thrown answer,
 * or "Could not reach the server." when the request got no answer or was refused before the server
 * took it. Nothing for any other error, the app's own uncoded text included: a read's uncoded error
 * is almost always a code fault.
 */
function errorStateMessage(error: unknown): string | undefined {
  const failure = failureKind(error);
  switch (failure.kind) {
    case "answer":
      return failure.text;
    case "no-answer":
    case "unreachable":
      return "Could not reach the server.";
    default:
      return undefined;
  }
}

/**
 * The text a failed action shows (`CreateRecordForm`, `ConfirmedAction`, `InlineField` and the
 * other confirming composites): a server function's thrown answer, a refusal's plain sentence or the
 * app's own text as it is; for a request that got no answer "The server did not answer. Check before
 * trying again.", since it may have run; for one refused before the server took it "Could not reach
 * the server. Nothing was saved."; for a 5xx no server function made "The server failed. Check before
 * trying again."; otherwise "The action failed.". It never shows a `KST_` code.
 */
function actionErrorText(error: unknown): string {
  const failure = failureKind(error);
  switch (failure.kind) {
    case "answer":
    case "own":
    case "refusal":
      return failure.text;
    case "no-answer":
      return "The server did not answer. Check before trying again.";
    case "server-failed":
      return "The server failed. Check before trying again.";
    case "unreachable":
      return "Could not reach the server. Nothing was saved.";
    default:
      return "The action failed.";
  }
}

export { actionErrorText, errorStateMessage };
