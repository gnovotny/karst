import type { ClientDiagnosticParams } from "@karst/atlas";
import {
  KST_QUERY_PRODUCER_INVARIANT_BROKEN,
  MSG_KST_QUERY_PRODUCER_INVARIANT_BROKEN,
} from "@karst/server-operation/query";

/**
 * The fault axis and its repair travel together, because a `user` fault reported with
 * `report-system-fault` sends the authoring model to the wrong repair - which is exactly what
 * shipped until the 2b branch review found it. A `system` fault has one repair and may omit it;
 * a `user` fault must name the repair its registry row lists.
 */
type ClientAttribution =
  | [fault: "system", params?: ClientDiagnosticParams, repairId?: string]
  | [fault: "user", params: ClientDiagnosticParams, repairId: string];

const CLIENT_EXECUTION_ERRORS = new WeakSet<object>();

/**
 * Trap-free identity for errors this runtime constructed. `instanceof` walks `[[GetPrototypeOf]]`,
 * which a thrown Proxy can make throw and authored code can forge with `setPrototypeOf`.
 */
export const isClientExecutionError = (error: unknown): error is ClientExecutionError =>
  typeof error === "object" && error !== null && CLIENT_EXECUTION_ERRORS.has(error);

export class ClientExecutionError extends Error {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly params: ClientDiagnosticParams;
  readonly repairId: string;
  constructor(code: string, message: string, ...attribution: ClientAttribution) {
    // Server diagnostics arrive with their code already leading the message.
    super(message === code || message.startsWith(`${code}:`) ? message : `${code}: ${message}`);
    const [fault, params = {}, repairId = "report-system-fault"] = attribution;
    this.name = "ClientExecutionError";
    this.code = code;
    this.fault = fault;
    this.params = params;
    this.repairId = repairId;
    CLIENT_EXECUTION_ERRORS.add(this);
  }
}

/** A cause message in a page diagnostic is cut here; the service bounds it again. */
const CAUSE_MESSAGE_LIMIT = 240;

/**
 * `message` cut to the cause limit. A cut through a surrogate pair drops its half: strict JSON
 * parsers refuse a lone one.
 */
export const boundedCauseMessage = (message: string): string =>
  message.slice(0, CAUSE_MESSAGE_LIMIT).replace(/\p{Cs}/gu, "");

/**
 * The QueryRuntime failures a managed read threw or rejected with (`readManagedQuery`), and every failure a
 * `stale` entry holds, thrown or not, which `thrownFailure` marks so `serverCodeFaultOf` can read it. A boundary
 * reads a marked failure's cause from its frozen data, so no authored getter or Proxy trap runs,
 * and a copy is not recognised. It proves the failure came from a managed read, not which
 * component read it: authored code can catch it and rethrow it from another component.
 */
const MANAGED_QUERY_FAILURES = new WeakSet<object>();

export const markManagedQueryFailure = (failure: object): void => {
  MANAGED_QUERY_FAILURES.add(failure);
};

/** An own data property's value: no authored getter or Proxy trap runs. */
const own = (value: object, key: string): unknown =>
  Object.getOwnPropertyDescriptor(value, key)?.value;

/**
 * Whether `value` is a failure a managed read threw, or Solid's wrapper of one (a read of a
 * computation the failure errored throws an `Error` with it as its own `cause`). It is its entry's,
 * not the successor code's: a re-run meets it as a read after the commit would, so it never fails
 * an update or a reveal (`shared-client-adapter.ts` `handsOff`, `image/registry.ts`
 * `componentRenderError`, `image/patch-transaction.ts`).
 */
export const isManagedQueryFailure = (value: unknown): boolean => {
  if (typeof value !== "object" || value === null) return false;
  if (MANAGED_QUERY_FAILURES.has(value)) return true;
  // A thrown proxy's traps may throw; such a value is no managed read's failure.
  try {
    const cause = value instanceof Error ? own(value, "cause") : undefined;
    return typeof cause === "object" && cause !== null && MANAGED_QUERY_FAILURES.has(cause);
  } catch {
    return false;
  }
};

/** The failure a managed read threw: `value` itself, or the one Solid's wrapper holds. */
export const managedQueryFailureOf = (value: unknown): object | undefined =>
  !isManagedQueryFailure(value)
    ? undefined
    : MANAGED_QUERY_FAILURES.has(value as object)
      ? (value as object)
      : (own(value as object, "cause") as object);

const DETAIL_LIMIT = 240;

/**
 * A thrown value as the `detail` of a failed update (KST_APP_CLIENT_UPDATE_FAILED) or reveal
 * (KST_ACTIVATION_TRANSACTION_FAILED), at most 240 characters: a managed read's failure
 * (`isManagedQueryFailure`) as its `code: message`, read from own data properties, since it is a plain
 * object that would print `[object Object]`; an `Error` as `name: message`; anything else by its
 * string form. This module imports no Solid package (the program runtime's census), so a reveal
 * names Solid's NotReadyError itself (`uncodedDetail`).
 */
export function failureDetail(error: unknown): string {
  let text: string;
  try {
    const failure = managedQueryFailureOf(error);
    const code = failure && own(failure, "code");
    const message = failure && own(failure, "message");
    text =
      typeof code === "string" && typeof message === "string"
        ? message.startsWith(`${code}:`)
          ? message
          : `${code}: ${message}`
        : error instanceof Error
          ? `${error.name}: ${error.message}`
          : // oxlint-disable-next-line typescript/no-base-to-string -- an authored thrown value prints by its own toString; a throwing one is caught below
            String(error);
  } catch {
    text = "unprintable exception";
  }
  return text.length > DETAIL_LIMIT ? `${text.slice(0, DETAIL_LIMIT - 1)}…` : text;
}

type FaultCause = { readonly causeCode: string; readonly causeMessage?: string };

/** A repair param's readable text: a string as it is, a list as JSON, nothing for an empty one. */
const paramText = (value: unknown): string =>
  typeof value === "string"
    ? value
    : Array.isArray(value)
      ? value.length === 0
        ? ""
        : JSON.stringify(value)
      : typeof value === "number" || typeof value === "boolean"
        ? String(value)
        : "";

/**
 * The code and message of a `ClientExecutionError`, in the shape `producerFault` takes. Authored
 * code can reach the constructor or overwrite `code`, so the code is bounded to the `KST_` name form
 * proves nothing. The message is the one the page received: one equal to the code (an
 * untyped user fault's) has none, and the `CODE: ` the constructor leads another with is cut (a
 * received text that itself began `CODE: ` loses that prefix). `params` follow as `key=value`, keys
 * sorted, a list as JSON, an empty one or one repeating the message left out. Past the cause bound
 * the text is cut, ending `…`, so the params survive `boundedCauseMessage` whole.
 */
function causeOf(error: object, params: ClientDiagnosticParams): FaultCause | undefined {
  const code = own(error, "code");
  if (typeof code !== "string" || !/^KST_[A-Z0-9_]+$/.test(code)) return undefined;
  const message = own(error, "message");
  const text =
    typeof message !== "string" || message === code
      ? ""
      : message.startsWith(`${code}: `)
        ? message.slice(code.length + 2)
        : message;
  const pairs = Object.keys(params)
    .sort()
    .flatMap((key) => {
      const value = paramText(params[key]);
      return value === "" || value === text ? [] : [`${key}=${value}`];
    });
  const tail = pairs.join(" ");
  const room = CAUSE_MESSAGE_LIMIT - (tail === "" ? 0 : tail.length + 1);
  const head =
    text.length <= room
      ? text
      : room > 1
        ? `${text.slice(0, room - 1).replace(/\p{Cs}$/u, "")}…`
        : "";
  const causeMessage = [head, tail].filter((part) => part !== "").join(" ");
  return causeMessage === "" ? { causeCode: code } : { causeCode: code, causeMessage };
}

/**
 * The causes of the user-fault errors this runtime builds from a server function's coded answer
 * (`admitted-server-operation.ts`) or a managed read's argument refusal (KST_SERVER_OPERATION_INPUT_REFUSED,
 * `managed-query-read.ts`), with their repair params, taken when the error is built: its params
 * are then plain data this runtime made, which authored code may later replace.
 */
const COMPONENT_CAUSES = new WeakMap<object, FaultCause>();

/** Marks `error` as one a component boundary names as the cause of its own report. */
export const markComponentCause = <E extends ClientExecutionError>(error: E): E => {
  const cause = causeOf(error, error.params);
  if (cause !== undefined) COMPONENT_CAUSES.set(error, cause);
  return error;
};

/**
 * The cause a `ClientExecutionError` names (`causeOf`): a marked one's with its repair params, any
 * other's code and message alone. Undefined for any other value.
 */
export function runtimeFaultCause(error: unknown): FaultCause | undefined {
  if (!isClientExecutionError(error)) return undefined;
  return COMPONENT_CAUSES.get(error) ?? causeOf(error, {});
}

/**
 * The system causes a managed read's adapter can refuse on that recur on every retry of the same
 * revision, so the read fails until Karst is fixed. KST_QUERY_HOST_AUTHORITY_FAILED, any `reason`:
 * the pinned revision's host cannot serve the read (`query-producer-missing`, a missing projection,
 * snapshot or host authority source). Every other system cause (lost transport, unknown outcome, a
 * pending image transition, an unavailable store or database) is one a retry or the next revision
 * can clear, and stays the component's own report.
 */
export const DETERMINISTIC_READ_FAULT_CODES: ReadonlySet<string> = new Set([
  "KST_QUERY_HOST_AUTHORITY_FAILED",
]);

/**
 * The transport causes of a failed managed read that a boundary publishes as their own system code,
 * with the repair of each code's registry row: the page's code did not fail.
 * KST_SERVER_OPERATION_OUTCOME_UNKNOWN is the client's catch of a request that got no answer (the
 * page is offline or the server is down); KST_SERVER_TRANSPORT_UNAVAILABLE is a host or protocol
 * refusal before acceptance, which a retry does not clear.
 */
const OWN_CODE_READ_FAULT_REPAIRS: ReadonlyMap<string, string> = new Map([
  ["KST_SERVER_TRANSPORT_UNAVAILABLE", "retry-after"],
  ["KST_SERVER_OPERATION_OUTCOME_UNKNOWN", "report-system-fault"],
]);

/** The cause that means the server could not be reached: a boundary shows a retryable load failure. */
export const UNAVAILABLE_READ_FAULT_CODE = "KST_SERVER_OPERATION_OUTCOME_UNKNOWN";

/**
 * The `KST_QUERY_PRODUCER_INVARIANT_BROKEN` failure a managed read threw, from it or from Solid's
 * wrapper of it, with its system cause code. Own data properties only: authored code can catch a
 * marked error, edit it and rethrow it.
 */
function systemReadFailure(
  value: unknown,
): { readonly params: object; readonly causeCode: string } | undefined {
  const failure = managedQueryFailureOf(value);
  if (failure === undefined) return undefined;
  const repair = own(failure, "repair");
  const params = typeof repair === "object" && repair !== null ? own(repair, "params") : undefined;
  if (
    own(failure, "code") !== KST_QUERY_PRODUCER_INVARIANT_BROKEN ||
    typeof params !== "object" ||
    params === null ||
    own(params, "causeFault") !== "system"
  )
    return undefined;
  const causeCode = own(params, "causeCode");
  return typeof causeCode === "string" ? { params, causeCode } : undefined;
}

/**
 * Whether `value` is a managed read's failure, or Solid's wrapper of one, whose system cause an app
 * boundary's caught-error list leaves out: KST_IMAGE_TRANSITION_PENDING (server calls are closed
 * while the page has not installed the served release, which the release state reports), or a
 * cause `managedReadSystemFault` publishes as its own system fault. Any other system cause is
 * published nowhere else, so the list keeps it.
 */
export const isKarstReadFailure = (value: unknown): boolean => {
  const causeCode = systemReadFailure(value)?.causeCode;
  return (
    causeCode === "KST_IMAGE_TRANSITION_PENDING" ||
    (causeCode !== undefined &&
      (OWN_CODE_READ_FAULT_REPAIRS.has(causeCode) || DETERMINISTIC_READ_FAULT_CODES.has(causeCode)))
  );
};

/**
 * Whether `value` is a managed read's failure because the server could not be reached
 * (`UNAVAILABLE_READ_FAULT_CODE`), or Solid's wrapper of one.
 */
export const isUnavailableReadFailure = (value: unknown): boolean =>
  systemReadFailure(value)?.causeCode === UNAVAILABLE_READ_FAULT_CODE;

/**
 * For a failed managed read whose adapter refused on a system cause the component's code did not
 * cause, that failure as the system fault a component boundary publishes for `slot` in place of its
 * own user-fault report, which would send the author to repair code that did not fail. A
 * deterministic host fault (`DETERMINISTIC_READ_FAULT_CODES`) is KST_QUERY_PRODUCER_INVARIANT_BROKEN
 * with the failure's own params and `slot`; a transport cause (`OWN_CODE_READ_FAULT_REPAIRS`) is
 * the cause's own code and repair, with `slot` and the cause's message. Undefined for anything
 * else.
 */
export function managedReadSystemFault(
  value: unknown,
  slot: string,
): ClientExecutionError | undefined {
  const failure = systemReadFailure(value);
  if (failure === undefined) return undefined;
  const { params, causeCode } = failure;
  const ownRepair = OWN_CODE_READ_FAULT_REPAIRS.get(causeCode);
  if (ownRepair !== undefined) {
    const message = own(params, "causeMessage");
    const kept: Record<string, string> = { slot };
    if (typeof message === "string") kept.causeMessage = boundedCauseMessage(message);
    return new ClientExecutionError(
      causeCode,
      kept.causeMessage ?? causeCode,
      "system",
      Object.freeze(kept),
      ownRepair,
    );
  }
  if (!DETERMINISTIC_READ_FAULT_CODES.has(causeCode)) return undefined;
  const kept: Record<string, string | number> = { slot };
  for (const key of ["phase", "generation", "causeCode", "causeMessage"] as const) {
    const param = own(params, key);
    if (typeof param === "string")
      kept[key] = key === "causeMessage" ? boundedCauseMessage(param) : param;
    else if (typeof param === "number") kept[key] = param;
  }
  return new ClientExecutionError(
    KST_QUERY_PRODUCER_INVARIANT_BROKEN,
    MSG_KST_QUERY_PRODUCER_INVARIANT_BROKEN,
    "system",
    Object.freeze(kept),
  );
}

/**
 * What a managed read's failure says of a server code fault: the fixed text after the query's Router
 * name, which says where the fix is. The page mints it, so nothing the server holds (the error's
 * class and message, the export name) reaches a page report.
 */
const SERVER_CODE_FAULT_MESSAGE = "the server function this query calls failed, not this component";
/** The most characters of a query's Router name a cause message shows: a longer one ends in `…`. */
const CAUSE_QUERY_NAME_LIMIT = 120;

/**
 * The server functions' answers that say the function's own code failed, which is no answer its
 * author wrote (`markServerAnswer`). An identity brand: authored code can build a
 * `ClientExecutionError` with any code and params, and such a value is not one.
 */
const SERVER_CODE_FAULTS = new WeakSet<object>();

/**
 * Marks a server function's coded answer as this runtime builds it (`throwCoded`), while its
 * params are plain data this runtime made. A user fault is a component cause
 * (`markComponentCause`). A server code fault is branded: the system
 * KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN with phase `handler` (an uncoded throw; the
 * client mints that code itself only with `settle`), or the user KST_INTERPRETED_FORM_UNSUPPORTED
 * (an interpreted server function's uncaught runtime error). A deliberate throw
 * (KST_UNCAUGHT_THROW), a typed refusal and a fault of another phase are not.
 */
export const markServerAnswer = <E extends ClientExecutionError>(error: E): E => {
  if (error.fault === "user") markComponentCause(error);
  if (
    error.fault === "system"
      ? error.code === "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" &&
        error.params.phase === "handler"
      : error.code === "KST_INTERPRETED_FORM_UNSUPPORTED"
  )
    SERVER_CODE_FAULTS.add(error);
  return error;
};

/** Whether `error` is a server function's answer saying its own code failed (`markServerAnswer`). */
export const isServerCodeFault = (error: unknown): boolean =>
  typeof error === "object" && error !== null && SERVER_CODE_FAULTS.has(error);

/** A list stays a list (KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS's capabilities to `add`); any other value is its string. */
export function stringParams(params: object): ClientDiagnosticParams {
  const out: Record<string, string | readonly string[]> = {};
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    out[key] = Array.isArray(value) ? value.map(String) : String(value);
  }
  return out;
}

/**
 * What a server function's call that settled failed throws in the page: its coded answer, marked
 * as this runtime builds it (`markServerAnswer`). An authored throw's answer (KST_UNCAUGHT_THROW)
 * carries the message the app wrote, its `name: message` display less the leading `name: `, as an
 * exported app's does: a page shows `error.message` and reads the code from `error.code`.
 */
export function settledFaultError(fault: {
  readonly code: string;
  readonly message: string;
  readonly fault: "user" | "system";
  readonly repair?: { readonly id: string; readonly params: object };
}): ClientExecutionError {
  const error = new ClientExecutionError(
    fault.code,
    fault.message,
    fault.fault,
    fault.repair === undefined ? {} : stringParams(fault.repair.params),
    // A diagnostic the registry gives no repair still reads as the user fault it is.
    fault.repair?.id ?? "report-system-fault",
  );
  if (fault.code === "KST_UNCAUGHT_THROW")
    error.message = fault.message.replace(/^[A-Za-z_$][\w$]*: /u, "");
  return markServerAnswer(error);
}

/**
 * What a managed read's failure adds when the cause its adapter refused on is a server code fault
 * (`refuseNativeAdapter`): the Router name of the query, and a cause message that leads with it in
 * place of the answer's own. Nothing for any other cause.
 */
export function serverCodeFaultCause(
  cause: unknown,
  query: string | undefined,
): { readonly causeQuery?: string; readonly causeMessage?: string } {
  if (
    query === undefined ||
    typeof cause !== "object" ||
    cause === null ||
    !SERVER_CODE_FAULTS.has(cause)
  )
    return {};
  const shown =
    query.length > CAUSE_QUERY_NAME_LIMIT
      ? `${query.slice(0, CAUSE_QUERY_NAME_LIMIT - 1).replace(/\p{Cs}$/u, "")}…`
      : query;
  return {
    causeQuery: query,
    causeMessage: `query ${JSON.stringify(shown)}: ${SERVER_CODE_FAULT_MESSAGE}`,
  };
}

/** The repair params of a managed read's failure, or of Solid's wrapper of one: own data only. */
function readFailureParams(value: unknown): object | undefined {
  const failure = managedQueryFailureOf(value);
  if (failure === undefined) return undefined;
  const repair = own(failure, "repair");
  const params = typeof repair === "object" && repair !== null ? own(repair, "params") : undefined;
  return typeof params === "object" && params !== null ? params : undefined;
}

/**
 * The cause message of a managed read's failure, or of Solid's wrapper of one, as its adapter kept
 * it (`refuseNativeAdapter`): what an app `Errored` that caught the failure shows its fallback for.
 * Undefined for a failure that names none and for any other value. The caller bounds it.
 */
export function readFailureCauseMessage(value: unknown): string | undefined {
  const params = readFailureParams(value);
  const message = params === undefined ? undefined : own(params, "causeMessage");
  return typeof message === "string" ? message : undefined;
}

/**
 * For a managed read's failure on a server code fault, or Solid's wrapper of one: the query's
 * Router name and the cause code. Only such a failure names its query (`serverCodeFaultCause`), and
 * the failure is frozen data this runtime made: own data properties only, as `systemReadFailure`.
 * Undefined for anything else.
 */
export function serverCodeFaultOf(
  value: unknown,
): { readonly query: string; readonly causeCode: string } | undefined {
  const params = readFailureParams(value);
  if (params === undefined) return undefined;
  const query = own(params, "causeQuery");
  const causeCode = own(params, "causeCode");
  return typeof query === "string" && typeof causeCode === "string"
    ? { query, causeCode }
    : undefined;
}

/**
 * The cause a component boundary names when it contains `value` and reports its own diagnostic
 * for its slot: for a failed managed read, or Solid's wrapper of one, the runtime fault its adapter
 * refused on (`refuseNativeAdapter`); for a marked user fault (`markComponentCause`), the error
 * itself. Undefined for anything else, which keeps its own report. No authored getter or Proxy trap
 * runs. The boundary bounds the message (`boundedCauseMessage`).
 */
export function containedFaultCause(value: unknown): FaultCause | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const marked = COMPONENT_CAUSES.get(value);
  if (marked !== undefined) return marked;
  const params = readFailureParams(value);
  const causeCode = params === undefined ? undefined : own(params, "causeCode");
  if (params === undefined || typeof causeCode !== "string") return undefined;
  const message = own(params, "causeMessage");
  return typeof message === "string" ? { causeCode, causeMessage: message } : { causeCode };
}
