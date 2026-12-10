import { createMemo, createRoot, flush } from "solid-js";
import { expect, test } from "vitest";

import { actionErrorText, errorStateMessage } from "../src/solid/composite/failure-text";
import { StorageComponentError } from "../src/solid/storage-runtime";

/** A coded error as Karst's client runtime throws one: its code leads its message. */
const coded = (code: string, message: string, fault: "user" | "system"): Error =>
  Object.assign(new Error(message === code ? code : `${code}: ${message}`), { code, fault });

/**
 * A failed managed read as Karst's client runtime throws it into render: a plain frozen object
 * whose repair params carry the cause the read's adapter refused on; on a user-fault cause it is
 * coded as that cause.
 */
const managedRead = (causeCode: string, causeMessage: string, causeFault: "user" | "system") =>
  Object.freeze({
    code: causeFault === "user" ? causeCode : "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
    fault: causeFault,
    message:
      causeFault === "user"
        ? `${causeCode}: ${causeMessage}`
        : "authoritative query producer invariant",
    retryable: true,
    repair: Object.freeze({
      id: causeFault === "user" ? "inspect-thrown-value" : "report-system-fault",
      params: Object.freeze({
        phase: "adapter",
        generation: 1,
        causeCode,
        causeMessage,
        causeFault,
      }),
    }),
  });

/** The error Solid's server-functions client throws for a response no server function made. */
const status = (code: number): Error =>
  Object.assign(new Error(`Server function call failed with status ${code}`), { status: code });

/** A refusal as Karst's client runtime throws it (`params`) and as an export's does (`repair`). */
const refusal = (code: string, params: object): Error[] => [
  Object.assign(new Error(`${code}: refused`), { code, fault: "user", params }),
  Object.assign(new Error(`${code}: refused`), {
    code,
    fault: "user",
    repair: { id: "x", params },
  }),
];

const storage = (code: string, reason: string): Error =>
  new StorageComponentError(400, {
    ok: false,
    reason,
    code,
    fault: "user",
    message: "refused",
    repair: { id: "x" },
  });

const DUE = "A due date is required for tasks.";
// A server function's `throw new Error(DUE)`: the thrown Error's `name: message` display.
const answer = coded("KST_UNCAUGHT_THROW", `Error: ${DUE}`, "user");
const noAnswer = coded(
  "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
  "server-operation transport failed with an unknown acceptance outcome",
  "system",
);
const unreachable = coded(
  "KST_SERVER_TRANSPORT_UNAVAILABLE",
  "server-operation transport unavailable",
  "system",
);

test.each([
  ["a server function's thrown answer", answer, DUE, DUE],
  [
    "a managed read whose server function threw",
    managedRead("KST_UNCAUGHT_THROW", `Error: ${DUE}`, "user"),
    DUE,
    DUE,
  ],
  [
    "Solid's wrapper of that read's failure",
    new Error("read failed", { cause: managedRead("KST_UNCAUGHT_THROW", `Error: ${DUE}`, "user") }),
    DUE,
    DUE,
  ],
  [
    "an authored Error subclass's thrown answer",
    coded("KST_UNCAUGHT_THROW", "ValidationError: Pick a contact.", "user"),
    "Pick a contact.",
    "Pick a contact.",
  ],
  [
    "an export's thrown answer, as Solid's client decodes it",
    Object.assign(new Error(DUE), { code: "KST_UNCAUGHT_THROW", fault: "user", status: 500 }),
    DUE,
    DUE,
  ],
  [
    "an export's thrown answer of an authored Error subclass",
    Object.assign(new Error("Pick a contact."), {
      name: "ValidationError",
      code: "KST_UNCAUGHT_THROW",
      fault: "user",
      status: 500,
    }),
    "Pick a contact.",
    "Pick a contact.",
  ],
  [
    "an export's code fault, which Solid's server hides",
    Object.assign(new Error("Internal Server Error"), { status: 500 }),
    undefined,
    "The action failed.",
  ],
  [
    "a thrown answer with no message",
    coded("KST_UNCAUGHT_THROW", "Error", "user"),
    undefined,
    "The action failed.",
  ],
  [
    "a thrown native code fault",
    coded("KST_UNCAUGHT_THROW", "TypeError: x is not a function", "user"),
    undefined,
    "The action failed.",
  ],
  [
    "a request that got no answer",
    noAnswer,
    "Could not reach the server.",
    "The server did not answer. Check before trying again.",
  ],
  [
    "a managed read that got no answer",
    managedRead("KST_SERVER_OPERATION_OUTCOME_UNKNOWN", "answer lost", "system"),
    "Could not reach the server.",
    "The server did not answer. Check before trying again.",
  ],
  [
    "a request refused before the server took it",
    unreachable,
    "Could not reach the server.",
    "Could not reach the server. Nothing was saved.",
  ],
  [
    "a managed read refused before the server took it",
    managedRead("KST_SERVER_TRANSPORT_UNAVAILABLE", "pre-accept refusal", "system"),
    "Could not reach the server.",
    "Could not reach the server. Nothing was saved.",
  ],
  [
    "another coded error",
    coded("KST_SERVER_OPERATION_INPUT_REFUSED", "argument 0 is not a string", "user"),
    undefined,
    "The action failed.",
  ],
  [
    "a message led by a code, with no code property",
    new Error("KST_EXAMPLE: refused"),
    undefined,
    "The action failed.",
  ],
  [
    "a read whose component code failed",
    managedRead("KST_QUERY_HOST_AUTHORITY_FAILED", "no producer", "system"),
    undefined,
    "The action failed.",
  ],
  [
    "a TypeError",
    new TypeError("Cannot read properties of undefined"),
    undefined,
    "The action failed.",
  ],
  [
    "the app's own Error",
    new Error("It's full, so nothing was saved."),
    undefined,
    "It's full, so nothing was saved.",
  ],
  [
    "a server function's rethrown code fault",
    coded("KST_UNCAUGHT_THROW", "Error: TypeError: x is not a function", "user"),
    undefined,
    "The action failed.",
  ],
  [
    "the app's own rethrown code fault",
    new Error("TypeError: x is not a function"),
    undefined,
    "The action failed.",
  ],
  [
    "an Error wrapping a code fault",
    new Error("Could not save.", { cause: new Error("step", { cause: new TypeError("x") }) }),
    undefined,
    "The action failed.",
  ],
  [
    "an Error wrapping a coded system fault",
    new Error("Could not save.", {
      cause: new Error("step", { cause: coded("KST_DATABASE_EXECUTION_FAILED", "x", "system") }),
    }),
    undefined,
    "The action failed.",
  ],
  [
    "an export's call that got no answer",
    Object.assign(
      new Error("KST_SERVER_OPERATION_OUTCOME_UNKNOWN: the server did not answer", {
        cause: new TypeError("Failed to fetch"),
      }),
      { code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN", fault: "system" },
    ),
    "Could not reach the server.",
    "The server did not answer. Check before trying again.",
  ],
  [
    "Solid's failed call answered 503 by no server function",
    status(503),
    "Could not reach the server.",
    "The server did not answer. Check before trying again.",
  ],
  [
    "Solid's failed call answered 500 by no server function",
    status(500),
    undefined,
    "The server failed. Check before trying again.",
  ],
  ["Solid's failed call answered 403", status(403), undefined, "The action failed."],
  [
    "Solid's call to a function the deployment lacks",
    Object.assign(
      new Error(
        "Server function is not part of the deployment that answered (version skew or removed function)",
      ),
      { status: 404, unknownFunction: true },
    ),
    undefined,
    "The app was updated; reload the page and try again.",
  ],
  [
    "Solid's arguments hint",
    new Error(
      "Server function arguments are sent as JSON by default and these arguments are not JSON-serializable. Call enableRichArguments() once at startup.",
    ),
    undefined,
    "The action failed.",
  ],
  [
    "Solid's stream failure",
    new Error("Malformed server function stream."),
    undefined,
    "The action failed.",
  ],
  ["a string", "Pick a date first.", undefined, "Pick a date first."],
  ["undefined", undefined, undefined, "The action failed."],
  ["an empty Error", new Error(""), undefined, "The action failed."],
])("%s", (_name, error, read, write) => {
  expect(errorStateMessage(error)).toBe(read);
  expect(actionErrorText(error)).toBe(write);
});

// Refusals the person can act on read as one plain sentence from their params; a read shows none.
test.each([
  ["KST_NO_SIGNED_IN_USER", { field: "assignee" }, "No one is signed in."],
  [
    "KST_UNIQUE_FIELD_CONFLICT",
    { entity: "Contact", field: "email" },
    "Another record already has this email.",
  ],
  [
    "KST_UNIQUE_FIELD_CONFLICT",
    { entity: "Task", field: "dueDate" },
    "Another record already has this due date.",
  ],
  [
    "KST_UNIQUE_FIELD_CONFLICT",
    { entity: "Link", field: "pageURL" },
    "Another record already has this page URL.",
  ],
  ["KST_UNIQUE_FIELD_CONFLICT", {}, "Another record already has this value."],
  [
    "KST_REFERENCE_CONSTRAINT_VIOLATED",
    { reason: "restrict-delete", targetEntity: "Contact", targetId: "c1" },
    "Other records still link to this one.",
  ],
  [
    "KST_REFERENCE_CONSTRAINT_VIOLATED",
    { reason: "missing-target", field: "contact", targetEntity: "Contact", targetId: "c1" },
    "The linked record no longer exists.",
  ],
  ["KST_REFERENCE_CONSTRAINT_VIOLATED", {}, "The action failed."],
  [
    "KST_WRITE_TARGET_STALE",
    { op: "update", entity: "Task", id: "t1" },
    "This record was changed or deleted; reload and try again.",
  ],
])("%s %j reads as plain text", (code, params, text) => {
  for (const error of refusal(code, params)) {
    expect(actionErrorText(error)).toBe(text);
    expect(errorStateMessage(error)).toBeUndefined();
  }
});

test.each([
  ["KST_STORAGE_QUOTA_EXCEEDED", "over-max", "The file is too large."],
  ["KST_STORAGE_QUOTA_EXCEEDED", "totalBytes", "Storage is full."],
  ["KST_STORAGE_QUOTA_EXCEEDED", "objectCount", "Storage is full."],
  ["KST_STORAGE_QUOTA_EXCEEDED", "over-quota", "Storage is full."],
  ["KST_UPLOAD_CONTENT_TYPE_NOT_ALLOWED", "disallowed-type", "This file type is not allowed."],
  ["KST_UPLOAD_DANGEROUS_CONTENT", "dangerous-magic", "This file is not allowed."],
  ["KST_UPLOAD_PENDING_LIMIT_EXCEEDED", "pending-cap", "Too many uploads are waiting to be saved."],
  ["KST_UPLOAD_GRANT_INVALID", "expired", "The action failed."],
  ["KST_STORAGE_ACCESS_DENIED", "forbidden", "The action failed."],
])("an upload refused %s (%s) reads as plain text", (code, reason, text) => {
  expect(actionErrorText(storage(code, reason))).toBe(text);
});

// Solid wraps a computation's error in a `StatusError` whose `cause` is the error; reading the
// errored computation outside a boundary, as an action's code may, throws that wrapper.
test("Solid's real wrapper of a failed read reads as the failure it holds", () => {
  const thrown = (failure: unknown): unknown =>
    createRoot((dispose) => {
      const rows = createMemo((): unknown => {
        throw failure;
      });
      flush();
      try {
        rows();
        return undefined;
      } catch (error) {
        return error;
      } finally {
        dispose();
      }
    });
  const answered = thrown(managedRead("KST_UNCAUGHT_THROW", `Error: ${DUE}`, "user"));
  expect(answered).toBeInstanceOf(Error);
  expect(answered).not.toHaveProperty("code");
  expect(errorStateMessage(answered)).toBe(DUE);
  expect(actionErrorText(answered)).toBe(DUE);
  const lost = thrown(managedRead("KST_SERVER_OPERATION_OUTCOME_UNKNOWN", "answer lost", "system"));
  expect(errorStateMessage(lost)).toBe("Could not reach the server.");
  expect(actionErrorText(lost)).toBe("The server did not answer. Check before trying again.");
});
