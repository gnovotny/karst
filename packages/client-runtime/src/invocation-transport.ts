import type {
  InvocationId,
  SanitizedFault,
  ServerFunctionRef,
  TypedHandlerRejectDiagnostic,
} from "@karst/server-operation";
import {
  admittedRedirect,
  decodeTransportJson,
  handlerRejectDiagnostic,
  isTypedHandlerRejectCode,
  encodeTransportTupleJson,
  MSG_KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
  MSG_HANDLER_KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
  MSG_KST_SERVER_TRANSPORT_UNAVAILABLE,
  MSG_KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN,
  REDIRECT_RESULT_HEADER,
  UNIT_RESULT_HEADER,
  TRANSPORT_CODEC_HEADER,
  TRANSPORT_CODEC_REVISION,
} from "@karst/server-operation";
import {
  ACTIVE_QUERY_KEYS_HEADER,
  ACTIVE_QUERY_KEYS_MAX_HEADER_BYTES,
} from "@karst/server-operation/query";
import { workCount } from "@karst/crypto/work";

export const SUBMISSION_CORRELATION_HEADER = "x-karst-submission-correlation" as const;

/** Canonical revision-1 request metadata; the native operation body is unchanged. */
export function encodeSubmissionCorrelationHeader(token: string): string | undefined {
  if (!/^[0-9a-f]{32}$/.test(token)) return undefined;
  const encoded = btoa(JSON.stringify({ revision: 1, token }))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/u, "");
  return encoded.length <= ACTIVE_QUERY_KEYS_MAX_HEADER_BYTES ? encoded : undefined;
}

export type InvocationRefusal =
  | {
      readonly ok: false;
      readonly code: "KST_SERVER_OPERATION_INPUT_REFUSED";
      readonly fault: "user";
      readonly message: string;
      readonly repair: {
        readonly id: "correct-server-operation-input";
        readonly params: {
          readonly reason: string;
          readonly path?: readonly string[];
        };
      };
    }
  | {
      readonly ok: false;
      readonly code: "KST_SERVER_OPERATION_IDENTITY_REFUSED";
      readonly fault: "user";
      readonly message: string;
      readonly repair: {
        readonly id: "use-opaque-operation-ref";
        readonly params: {
          readonly reason: string;
          readonly path?: readonly string[];
        };
      };
    }
  | {
      readonly ok: false;
      readonly code: "KST_SERVER_TRANSPORT_UNAVAILABLE";
      readonly fault: "system";
      readonly message: string;
      readonly repair: {
        readonly id: "retry-after";
        readonly params: { readonly phase: "pre-accept" };
      };
    }
  | {
      readonly ok: false;
      readonly code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN";
      readonly fault: "system";
      readonly message: string;
      readonly repair: {
        readonly id: "report-system-fault";
        readonly params: { readonly phase: "outcome-unknown" };
      };
    }
  | {
      readonly ok: false;
      readonly code: "KST_IMAGE_TRANSITION_PENDING";
      readonly fault: "system";
      readonly message: string;
      readonly repair: {
        readonly id: "retry-after";
        readonly params: { readonly reason: "transition-pending" };
      };
    }
  | {
      readonly ok: false;
      readonly code: "KST_UI_DELIVERY_FAILED_AFTER_APPLY";
      readonly fault: "system";
      readonly message: string;
      readonly repair: {
        readonly id: "reload-exact-predecessor";
        readonly params: { readonly reason: "terminal-ui-delivery" };
      };
    }
  | {
      readonly ok: false;
      readonly code: "KST_ACCOUNT_STORE_UNAVAILABLE";
      readonly fault: "system";
      readonly message: string;
      readonly repair: {
        readonly id: "report-system-fault";
        readonly params: { readonly reason: "store-fault" };
      };
    }
  | {
      /** The host could not serve a query read (`query-producer-missing`, …); nothing ran. */
      readonly ok: false;
      readonly code: "KST_QUERY_HOST_AUTHORITY_FAILED";
      readonly fault: "system";
      readonly message: string;
      readonly repair: {
        readonly id: "report-system-fault";
        readonly params: { readonly reason: string };
      };
    }
  | TypedUserInvocationRefusal;

/**
 * Any other typed user refusal from the host, such as KST_LIVE_QUERY_ATTACHMENT_REFUSED. It keeps its
 * originating code and repair instead of becoming KST_SERVER_TRANSPORT_UNAVAILABLE.
 */
export interface TypedUserInvocationRefusal {
  readonly ok: false;
  readonly code: `KST_${string}`;
  readonly fault: "user";
  readonly message: string;
  readonly repair: {
    readonly id: string;
    readonly params: Readonly<Record<string, string>>;
  };
}

/** A user fault the typed table has no row for. Its message is its code; some have no repair. */
export interface UntypedUserFault {
  readonly code: `KST_${string}`;
  readonly fault: "user";
  readonly message: string;
  readonly repair?: {
    readonly id: string;
    readonly params: Readonly<Record<string, string | readonly string[]>>;
  };
}

export type InvocationSettlement<Result> =
  | {
      readonly status: "succeeded";
      readonly invocationId: InvocationId;
      readonly result: Result;
    }
  | {
      readonly status: "failed";
      readonly invocationId: InvocationId;
      readonly fault: SanitizedFault | TypedHandlerRejectDiagnostic | UntypedUserFault;
    };

export type InvocationAcceptance<Result> =
  | InvocationRefusal
  | {
      readonly ok: true;
      readonly invocationId: InvocationId;
      readonly settlement: Promise<InvocationSettlement<Result>>;
    };

export interface InvocationOccurrenceCoordinate {
  /** Hybrid component definition identity (exported bare / `path#name`). */
  readonly ownerId: string;
  /** Invocation declaration's local binding name. */
  readonly declaration: string;
}

/**
 * Browser-side acceptance port. The runtime supplies the declaration coordinate
 * from its projected invocation handle; host authority and request identity
 * remain absent and are attached only by the trusted host implementation.
 */
export interface InvocationTransportPort {
  accept<Args extends readonly unknown[], Result>(input: {
    readonly callableId: string;
    readonly occurrence: InvocationOccurrenceCoordinate;
    /** Genuine same-realm host capability; absent on the HTTP path. */
    readonly ref?: ServerFunctionRef<Args, Result>;
    readonly args: Args;
    readonly signal: AbortSignal;
    /** Fresh client correlation for a managed operation; never host authority. */
    readonly correlationToken?: string;
  }): Promise<InvocationAcceptance<Result>>;
  /** T3A browser path: the host resolves this opaque admitted reference. */
  readonly acceptServerReference?: <Args extends readonly unknown[], Result>(input: {
    readonly serverReferenceId: string;
    /** Solid GET is reserved for admitted queries; direct calls/actions use POST. */
    readonly transport?: "operation" | "query";
    readonly args: Args;
    readonly signal: AbortSignal;
    readonly correlationToken?: string;
  }) => Promise<InvocationAcceptance<Result>>;
  /** Lookup, or an explicit same-token retransmission, of one original request. */
  readonly resolveServerReference?: <Args extends readonly unknown[], Result>(input: {
    readonly serverReferenceId: string;
    readonly transport: "operation";
    readonly args: Args;
    readonly signal: AbortSignal;
    readonly correlationToken: string;
    readonly retransmit?: boolean;
  }) => Promise<InvocationCorrelationResolution<Result>>;
  /**
   * Host-composition seam for Solid's public server-function request/response
   * hooks. Authored modules never receive this control surface.
   */
  readonly installSolidServerFunctionClient?: (
    adapter: SolidServerFunctionClientAdapter,
  ) => () => void;
  /**
   * Counts `work` as a server call in flight until it settles, as the accepted calls are: a live
   * read's value waits for its binding after its answer is decoded.
   */
  readonly countInFlight?: (work: Promise<unknown>) => void;
  /**
   * Whether this document's server operations closed for good (a route navigation, a failed UI
   * delivery, a refused bootstrap): every new call refuses locally, so asking again cannot help.
   */
  readonly operationsEnded?: () => boolean;
}

export type InvocationCorrelationResolution<Result> =
  | { readonly state: "unknown" | "refused" }
  | { readonly state: "response"; readonly acceptance: InvocationAcceptance<Result> };

export interface SolidServerFunctionMetadata {
  readonly method?: "GET" | "POST";
  readonly name?: string;
  readonly [key: string]: unknown;
}

export interface SolidServerFunctionClientContext {
  readonly id: string;
  readonly meta: SolidServerFunctionMetadata | undefined;
  /** This adapter's request-local value returned by responseHandler.capture. */
  readonly captured?: unknown;
}

export interface SolidServerFunctionResponseContext<
  Context = unknown,
> extends SolidServerFunctionClientContext {
  readonly args: unknown[];
  readonly context: Context;
}

export interface SolidServerFunctionDecodedResponseContext<
  Context = unknown,
> extends SolidServerFunctionResponseContext<Context> {
  /** The complete JSON value from this response before the Router result is unwrapped. */
  readonly payload: unknown;
  readonly result: unknown;
}

/** Narrow structural view of Solid 2's public client hook pair. */
export interface SolidServerFunctionClientAdapter<Context = unknown> {
  readonly prepareRequest?: (
    init: RequestInit,
    context: SolidServerFunctionClientContext,
  ) => RequestInit | void | Promise<RequestInit | void>;
  readonly responseHandler?: Readonly<{
    readonly capture?: (context: SolidServerFunctionClientContext) => Context;
    /** Returns `true` when this handler delivered the response to Router's flight consumers. */
    readonly handle: (
      response: Response,
      context: SolidServerFunctionResponseContext<Context>,
    ) => boolean | void;
    readonly decoded?: (
      response: Response,
      context: SolidServerFunctionDecodedResponseContext<Context>,
    ) => void;
  }>;
  /**
   * Stock Solid's `hasFlightMetadata` delivery for an operation (POST) response that no
   * response handler delivered, recovered responses included. The installer supplies it
   * because only its Solid instance reaches Router's consumers.
   */
  readonly deliverUnclaimedFlight?: (response: Response) => void | Promise<void>;
}

/**
 * Normalize the client-carried declaration coordinate before invoking the
 * injected capability. Runtime object width cannot smuggle host-attached fields
 * or an instance chain across this seam.
 */
export function createInvocationTransportPort(
  accept: InvocationTransportPort["accept"],
  acceptServerReference?: NonNullable<InvocationTransportPort["acceptServerReference"]>,
  installSolidServerFunctionClient?: NonNullable<
    InvocationTransportPort["installSolidServerFunctionClient"]
  >,
  resolveServerReference?: NonNullable<InvocationTransportPort["resolveServerReference"]>,
): InvocationTransportPort {
  return Object.freeze({
    accept<Args extends readonly unknown[], Result>(input: {
      readonly callableId: string;
      readonly occurrence: InvocationOccurrenceCoordinate;
      readonly ref?: ServerFunctionRef<Args, Result>;
      readonly args: Args;
      readonly signal: AbortSignal;
      readonly correlationToken?: string;
    }): Promise<InvocationAcceptance<Result>> {
      return accept({
        callableId: input.callableId,
        occurrence: Object.freeze({
          ownerId: input.occurrence.ownerId,
          declaration: input.occurrence.declaration,
        }),
        ...(input.ref === undefined ? {} : { ref: input.ref }),
        args: input.args,
        signal: input.signal,
        ...(input.correlationToken === undefined
          ? {}
          : { correlationToken: input.correlationToken }),
      });
    },
    acceptServerReference<Args extends readonly unknown[], Result>(input: {
      readonly serverReferenceId: string;
      readonly transport?: "operation" | "query";
      readonly args: Args;
      readonly signal: AbortSignal;
      readonly correlationToken?: string;
    }): Promise<InvocationAcceptance<Result>> {
      if (acceptServerReference === undefined) {
        return Promise.resolve({
          ok: false,
          code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
          fault: "system",
          message: MSG_KST_SERVER_TRANSPORT_UNAVAILABLE,
          repair: Object.freeze({
            id: "retry-after",
            params: Object.freeze({ phase: "pre-accept" }),
          }),
        });
      }
      return acceptServerReference({
        serverReferenceId: input.serverReferenceId,
        ...(input.transport === undefined ? {} : { transport: input.transport }),
        args: Object.freeze([...input.args]),
        signal: input.signal,
        ...(input.correlationToken === undefined
          ? {}
          : { correlationToken: input.correlationToken }),
      });
    },
    ...(resolveServerReference === undefined
      ? {}
      : {
          resolveServerReference<Args extends readonly unknown[], Result>(input: {
            readonly serverReferenceId: string;
            readonly transport: "operation";
            readonly args: Args;
            readonly signal: AbortSignal;
            readonly correlationToken: string;
            readonly retransmit?: boolean;
          }): Promise<InvocationCorrelationResolution<Result>> {
            return resolveServerReference({
              serverReferenceId: input.serverReferenceId,
              transport: "operation",
              args: Object.freeze([...input.args]) as Args,
              signal: input.signal,
              correlationToken: input.correlationToken,
              ...(input.retransmit === undefined ? {} : { retransmit: input.retransmit }),
            });
          },
        }),
    ...(installSolidServerFunctionClient === undefined
      ? {}
      : {
          installSolidServerFunctionClient(adapter: SolidServerFunctionClientAdapter): () => void {
            return installSolidServerFunctionClient(adapter);
          },
        }),
  });
}

/**
 * Network capability injected by the composition root. The adapter fixes the
 * endpoint and Solid wire; the carrier supplies origin and browser policy.
 */
export type InvocationFetch = (input: string, init: RequestInit) => Promise<Response>;

const TERMINAL_PHASES = new Set([
  "accept",
  "attempt",
  "handler",
  "commit",
  "settle",
  "recover",
  "fence",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Reflect.ownKeys(value);
  return (
    keys.length === expected.length &&
    keys.every((key) => typeof key === "string" && expected.includes(key))
  );
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function nonWhitespaceString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function pathFrom(value: unknown): readonly string[] | undefined | null {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((part) => typeof part !== "string")) {
    return null;
  }
  return Object.freeze([...value]);
}

function preAcceptProtocolRefusal(): InvocationRefusal {
  return Object.freeze({
    ok: false,
    code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
    fault: "system",
    message: MSG_KST_SERVER_TRANSPORT_UNAVAILABLE,
    repair: Object.freeze({
      id: "retry-after",
      params: Object.freeze({ phase: "pre-accept" }),
    }),
  });
}

function unknownOutcomeProtocolRefusal(): InvocationRefusal {
  return Object.freeze({
    ok: false,
    code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
    fault: "system",
    message: "server-operation transport failed with an unknown acceptance outcome",
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ phase: "outcome-unknown" }),
    }),
  });
}

function malformedUserRefusal(): InvocationRefusal {
  const params = Object.freeze({ reason: "invalid-refusal-envelope" });
  return Object.freeze({
    ok: false,
    code: "KST_SERVER_OPERATION_INPUT_REFUSED",
    fault: "user",
    message: "server-operation invocation refused before acceptance: invalid-refusal-envelope",
    repair: Object.freeze({
      id: "correct-server-operation-input",
      params,
    }),
  });
}

function isRecognizableUserRefusal(value: unknown): boolean {
  return (
    isRecord(value) &&
    value.ok === false &&
    (value.code === "KST_SERVER_OPERATION_INPUT_REFUSED" ||
      value.code === "KST_SERVER_OPERATION_IDENTITY_REFUSED") &&
    value.fault === "user"
  );
}

function decodedRefusal(value: unknown): InvocationRefusal | null {
  if (
    !isRecord(value) ||
    value.ok !== false ||
    !isRecord(value.repair) ||
    !isRecord(value.repair.params)
  ) {
    return null;
  }

  if (
    value.code === "KST_SERVER_TRANSPORT_UNAVAILABLE" &&
    value.fault === "system" &&
    value.repair.id === "retry-after" &&
    hasExactKeys(value.repair.params, ["phase"]) &&
    value.repair.params.phase === "pre-accept"
  ) {
    return preAcceptProtocolRefusal();
  }

  if (
    value.code === "KST_IMAGE_TRANSITION_PENDING" &&
    value.fault === "system" &&
    value.repair.id === "retry-after" &&
    hasExactKeys(value.repair.params, ["reason"]) &&
    value.repair.params.reason === "transition-pending" &&
    hasExactKeys(value, ["ok", "code", "fault", "message", "repair"]) &&
    hasExactKeys(value.repair, ["id", "params"]) &&
    nonEmptyString(value.message)
  ) {
    return Object.freeze({
      ok: false,
      code: "KST_IMAGE_TRANSITION_PENDING",
      fault: "system",
      message: value.message,
      repair: Object.freeze({
        id: "retry-after",
        params: Object.freeze({ reason: "transition-pending" }),
      }),
    });
  }

  if (
    value.code === "KST_UI_DELIVERY_FAILED_AFTER_APPLY" &&
    value.fault === "system" &&
    value.repair.id === "reload-exact-predecessor" &&
    hasExactKeys(value.repair.params, ["reason"]) &&
    value.repair.params.reason === "terminal-ui-delivery" &&
    hasExactKeys(value, ["ok", "code", "fault", "message", "repair"]) &&
    hasExactKeys(value.repair, ["id", "params"]) &&
    nonEmptyString(value.message)
  ) {
    return Object.freeze({
      ok: false,
      code: "KST_UI_DELIVERY_FAILED_AFTER_APPLY",
      fault: "system",
      message: value.message,
      repair: Object.freeze({
        id: "reload-exact-predecessor",
        params: Object.freeze({ reason: "terminal-ui-delivery" }),
      }),
    });
  }

  if (
    !hasExactKeys(value, ["ok", "code", "fault", "message", "repair"]) ||
    !hasExactKeys(value.repair, ["id", "params"])
  ) {
    return null;
  }

  // The gateway could not read the account store, so nothing ran.
  if (
    value.code === "KST_ACCOUNT_STORE_UNAVAILABLE" &&
    value.fault === "system" &&
    value.repair.id === "report-system-fault" &&
    hasExactKeys(value.repair.params, ["reason"]) &&
    value.repair.params.reason === "store-fault" &&
    nonEmptyString(value.message)
  ) {
    return Object.freeze({
      ok: false,
      code: "KST_ACCOUNT_STORE_UNAVAILABLE",
      fault: "system",
      message: value.message,
      repair: Object.freeze({
        id: "report-system-fault",
        params: Object.freeze({ reason: "store-fault" }),
      }),
    });
  }

  // The host could not serve a query read, so nothing ran; the page keeps its code and reason.
  if (
    value.code === "KST_QUERY_HOST_AUTHORITY_FAILED" &&
    value.fault === "system" &&
    value.repair.id === "report-system-fault" &&
    hasExactKeys(value.repair.params, ["reason"]) &&
    nonEmptyString(value.repair.params.reason) &&
    nonEmptyString(value.message)
  ) {
    return Object.freeze({
      ok: false,
      code: "KST_QUERY_HOST_AUTHORITY_FAILED",
      fault: "system",
      message: value.message,
      repair: Object.freeze({
        id: "report-system-fault",
        params: Object.freeze({ reason: value.repair.params.reason }),
      }),
    });
  }

  if (
    value.code !== "KST_SERVER_OPERATION_INPUT_REFUSED" &&
    value.code !== "KST_SERVER_OPERATION_IDENTITY_REFUSED"
  )
    return typedUserRefusal(value);
  const opaque = value.code === "KST_SERVER_OPERATION_IDENTITY_REFUSED";
  if (
    value.fault !== "user" ||
    value.repair.id !== (opaque ? "use-opaque-operation-ref" : "correct-server-operation-input")
  ) {
    return null;
  }
  const params = value.repair.params;
  if (
    !hasExactKeys(params, params.path === undefined ? ["reason"] : ["reason", "path"]) ||
    !nonEmptyString(params.reason)
  ) {
    return null;
  }
  const path = pathFrom(params.path);
  if (path === null) return null;
  const repairParams = Object.freeze({
    reason: params.reason,
    ...(path === undefined ? {} : { path }),
  });
  const message = `server-operation invocation refused before acceptance: ${params.reason}`;
  return opaque
    ? Object.freeze({
        ok: false,
        code: "KST_SERVER_OPERATION_IDENTITY_REFUSED",
        fault: "user",
        message,
        repair: Object.freeze({ id: "use-opaque-operation-ref" as const, params: repairParams }),
      })
    : Object.freeze({
        ok: false,
        code: "KST_SERVER_OPERATION_INPUT_REFUSED",
        fault: "user",
        message,
        repair: Object.freeze({
          id: "correct-server-operation-input" as const,
          params: repairParams,
        }),
      });
}

const USER_REFUSAL_CODE = /^KST_[A-Z0-9_]+$/;

function typedUserRefusal(value: Record<string, unknown>): TypedUserInvocationRefusal | null {
  const repair = value.repair;
  if (!isRecord(repair) || !isRecord(repair.params)) return null;
  const params = repair.params;
  if (
    value.fault !== "user" ||
    typeof value.code !== "string" ||
    !USER_REFUSAL_CODE.test(value.code) ||
    value.code === "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" ||
    value.code === "KST_SERVER_TRANSPORT_UNAVAILABLE" ||
    !nonEmptyString(value.message) ||
    !nonEmptyString(repair.id) ||
    Object.values(params).some((param) => typeof param !== "string")
  ) {
    return null;
  }
  return Object.freeze({
    ok: false,
    code: value.code as `KST_${string}`,
    fault: "user",
    message: value.message,
    repair: Object.freeze({
      id: repair.id,
      params: Object.freeze({ ...params }) as Readonly<Record<string, string>>,
    }),
  });
}

/**
 * The server chose this code and fault, so a well-formed answer keeps them. Only the shape is checked
 * here: a code with a table row answers to that row alone, and malformed answers stay KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN.
 */
function decodedUntypedUserFault(value: unknown): UntypedUserFault | null {
  if (
    !isRecord(value) ||
    value.ok !== false ||
    value.fault !== "user" ||
    typeof value.code !== "string" ||
    !USER_REFUSAL_CODE.test(value.code) ||
    value.code === "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" ||
    value.code === "KST_SERVER_TRANSPORT_UNAVAILABLE" ||
    isTypedHandlerRejectCode(value.code) ||
    value.message !== value.code
  )
    return null;
  const fault = {
    code: value.code as `KST_${string}`,
    fault: "user",
    message: value.code,
  } as const;
  if (hasExactKeys(value, ["ok", "code", "fault", "message"])) return Object.freeze(fault);
  if (!hasExactKeys(value, ["ok", "code", "fault", "message", "repair"])) return null;
  const repair = value.repair;
  if (!isRecord(repair) || !nonEmptyString(repair.id)) return null;
  if (!hasExactKeys(repair, repair.params === undefined ? ["id"] : ["id", "params"])) return null;
  const params = repair.params ?? {};
  if (
    !isRecord(params) ||
    !Object.values(params).every(
      (param) =>
        typeof param === "string" ||
        (Array.isArray(param) && param.every((entry) => typeof entry === "string")),
    )
  )
    return null;
  return Object.freeze({
    ...fault,
    repair: Object.freeze({
      id: repair.id,
      params: Object.freeze({ ...params }) as Readonly<Record<string, string | readonly string[]>>,
    }),
  });
}

function decodedTerminalFault(value: unknown, invocationId: string): SanitizedFault | null {
  if (isRecord(value) && value.code === "KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN") {
    const params = isRecord(value.repair) ? value.repair.params : undefined;
    if (
      !isRecord(params) ||
      params.invocationId !== invocationId ||
      typeof params.fence !== "number" ||
      !Number.isInteger(params.fence) ||
      params.fence < 1
    ) {
      return null;
    }
    return Object.freeze({
      code: "KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN",
      fault: "system",
      message: MSG_KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN,
      repair: Object.freeze({
        id: "check-kept-writes",
        params: Object.freeze({ invocationId, fence: params.fence }),
      }),
    });
  }
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["code", "fault", "message", "repair"]) ||
    value.code !== "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" ||
    value.fault !== "system" ||
    !isRecord(value.repair) ||
    !hasExactKeys(value.repair, ["id", "params"]) ||
    value.repair.id !== "report-system-fault" ||
    !isRecord(value.repair.params)
  ) {
    return null;
  }
  const params = value.repair.params;
  const hasInvocationId = Object.prototype.hasOwnProperty.call(params, "invocationId");
  const expectedKeys = [
    "phase",
    ...(hasInvocationId ? ["invocationId"] : []),
    ...(params.fence === undefined ? [] : ["fence"]),
  ];
  if (
    !hasExactKeys(params, expectedKeys) ||
    !nonEmptyString(params.phase) ||
    !TERMINAL_PHASES.has(params.phase) ||
    (hasInvocationId && params.invocationId !== invocationId) ||
    (params.fence !== undefined &&
      (typeof params.fence !== "number" || !Number.isInteger(params.fence) || params.fence < 1))
  ) {
    return null;
  }
  return Object.freeze({
    code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
    fault: "system",
    message:
      params.phase === "handler"
        ? MSG_HANDLER_KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN
        : MSG_KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({
        phase: params.phase as
          | "accept"
          | "attempt"
          | "handler"
          | "commit"
          | "settle"
          | "recover"
          | "fence",
        invocationId,
        ...(params.fence === undefined ? {} : { fence: params.fence }),
      }),
    }),
  });
}

function acceptedProtocolFailure<Result>(invocationId: InvocationId): InvocationAcceptance<Result> {
  const fault = Object.freeze({
    code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" as const,
    fault: "system" as const,
    message: MSG_KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
    repair: Object.freeze({
      id: "report-system-fault" as const,
      params: Object.freeze({
        phase: "settle" as const,
        invocationId,
      }),
    }),
  });
  return Object.freeze({
    ok: true,
    invocationId,
    settlement: Promise.resolve(
      Object.freeze({
        status: "failed" as const,
        invocationId,
        fault,
      }),
    ),
  });
}

function responseInvocationId(response: Response): InvocationId | undefined {
  const value = response.headers.get("x-karst-invocation-id");
  return nonWhitespaceString(value) ? (value as InvocationId) : undefined;
}

function decodedSolidAcceptance<Result>(
  response: Response,
  value: unknown,
): InvocationAcceptance<Result> {
  const invocationId = responseInvocationId(response);
  const failed = response.headers.has("x-server-function-error");

  if (invocationId === undefined) {
    if (!failed) return unknownOutcomeProtocolRefusal();
    const refusal = decodedRefusal(value);
    if (refusal !== null) return refusal;
    if (isRecognizableUserRefusal(value)) return malformedUserRefusal();
    return preAcceptProtocolRefusal();
  }

  if (failed) {
    let reject: TypedHandlerRejectDiagnostic | undefined;
    if (
      isRecord(value) &&
      value.ok === false &&
      hasExactKeys(
        value,
        value.code === "KST_UNCAUGHT_THROW"
          ? ["ok", "code", "fault", "message", "repair", "thrown"]
          : ["ok", "code", "fault", "message", "repair"],
      )
    ) {
      const diagnostic = handlerRejectDiagnostic(
        value.code,
        value.fault,
        value.repair,
        value.thrown,
      );
      if (diagnostic?.message === value.message) reject = diagnostic;
    }
    const fault =
      reject ?? decodedTerminalFault(value, invocationId) ?? decodedUntypedUserFault(value);
    if (fault === null) return acceptedProtocolFailure(invocationId);
    return Object.freeze({
      ok: true,
      invocationId,
      settlement: Promise.resolve(
        Object.freeze({
          status: "failed" as const,
          invocationId,
          fault,
        }),
      ),
    });
  }

  return Object.freeze({
    ok: true,
    invocationId,
    settlement: Promise.resolve(
      Object.freeze({
        status: "succeeded" as const,
        invocationId,
        result: value as Result,
      }),
    ),
  });
}

let nextServerFunctionInstance = 0;

/** `@solidjs/web`'s scripted redirect carrier, `<status> <absolute-url>`, which Router follows. */
const SOLID_REDIRECT_HEADER = "x-server-function-redirect";

/**
 * A committed thrown redirect arrives as `<status> <location>`, the location as authored. Upstream
 * resolves it against `request.url`, the data address of the call; this resolves it against the
 * same address on the page's origin and hands Router Solid's absolute carrier, so a same-origin
 * target navigates softly. Without a page location there is no base to resolve against and no
 * Router to follow it; the throw settles the call as the coded accepted protocol failure.
 */
function withSolidRedirect(response: Response, address: string): Response {
  const carried = response.headers.get(REDIRECT_RESULT_HEADER);
  if (carried === null) return response;
  const at = carried.indexOf(" ");
  const redirect = { status: Number(carried.slice(0, at)), location: carried.slice(at + 1) };
  if (at < 0 || !admittedRedirect(redirect) || response.headers.has(SOLID_REDIRECT_HEADER)) {
    throw new TypeError("server-function redirect carrier is malformed");
  }
  const page = (globalThis as { readonly location?: { readonly href?: unknown } }).location?.href;
  if (typeof page !== "string")
    throw new TypeError("server-function redirect needs a page location");
  const headers = new Headers(response.headers);
  headers.delete(REDIRECT_RESULT_HEADER);
  headers.set(
    SOLID_REDIRECT_HEADER,
    `${redirect.status} ${new URL(redirect.location, new URL(address, page)).href}`,
  );
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function readSolidJson(
  response: Response,
  transport: "operation" | "query",
): Promise<{
  readonly payload: unknown;
  readonly result: unknown;
}> {
  if (response.headers.get("x-server-function-format") !== "8") {
    throw new TypeError("server-function response did not use JSON format 8");
  }
  const unitHeader = response.headers.get(UNIT_RESULT_HEADER);
  const unit = unitHeader !== null;
  if (
    unit &&
    (unitHeader !== "1" ||
      transport !== "operation" ||
      response.headers.has("x-server-function-error"))
  ) {
    throw new TypeError("server-function unit result marker is malformed");
  }
  const text = await response.text();
  const codec = response.headers.get(TRANSPORT_CODEC_HEADER);
  if (codec !== null && codec !== TRANSPORT_CODEC_REVISION) {
    throw new TypeError("server-function transport codec is not admitted");
  }
  const readPayload = (): unknown => {
    const decoded = decodeTransportJson(text, codec);
    if (!decoded.ok) throw new TypeError("server-function transport payload is malformed");
    return decoded.value;
  };
  if (!response.headers.has("x-single-flight")) {
    if (unit) {
      if (text.length !== 0 || codec !== null) {
        throw new TypeError("server-function unit response carried a value");
      }
      return { payload: undefined, result: undefined };
    }
    const decoded = readPayload();
    if (transport === "query" && response.headers.get("x-karst-query-envelope") === "3") {
      if (!isRecord(decoded) || !hasExactKeys(decoded, ["value", "karstQuery"])) {
        throw new TypeError("server-function query response is malformed");
      }
      return { payload: decoded, result: decoded.value };
    }
    return { payload: decoded, result: decoded };
  }
  const decoded = readPayload();
  const value: readonly string[] = unit ? [] : ["value"];
  if (
    !isRecord(decoded) ||
    !(
      hasExactKeys(decoded, [...value, "data"]) ||
      hasExactKeys(decoded, [...value, "data", "karstQueries"])
    )
  ) {
    throw new TypeError("server-function single-flight response is malformed");
  }
  return { payload: decoded, result: unit ? undefined : decoded.value };
}

/** How long one try of a read may go unanswered: then it is aborted and counts as no answer. */
const READ_ATTEMPT_DEADLINE_MS = 15_000;
/** The wait before each further try of a read that got no answer: three more tries in about 5 s. */
const READ_RETRY_DELAYS_MS: readonly number[] = Object.freeze([500, 1_500, 3_000]);

/** A read's answer, and the call that stops the caller's abort reaching it once its body is read. */
interface ReadAnswer {
  readonly response: Response;
  readonly done: () => void;
}

/**
 * Sends a read (GET) and sends it again after each of READ_RETRY_DELAYS_MS while a try gets no
 * answer: its fetch rejects, or nothing answers within READ_ATTEMPT_DEADLINE_MS. Any response is an
 * answer and is returned, whatever its status. The last try's failure is thrown. A read is safe to
 * send again; a write is not, since a write with an unknown outcome may have run, so writes never
 * come here. The caller's signal aborts the try in flight and every later one, and a read
 * `mayRetry` no longer admits (a superseded read) is not sent again. The answered try keeps
 * following the caller's signal, so an abort still stops its body, until its `done` runs.
 */
async function fetchRead(
  send: InvocationFetch,
  url: string,
  init: RequestInit,
  mayRetry: () => boolean,
): Promise<ReadAnswer> {
  const caller = init.signal ?? undefined;
  for (let tries = 0; ; tries += 1) {
    try {
      return await fetchReadAttempt(send, url, init, caller);
    } catch (error) {
      if (caller?.aborted || tries === READ_RETRY_DELAYS_MS.length || !mayRetry()) throw error;
    }
    await abortableDelay(READ_RETRY_DELAYS_MS[tries]!, caller);
    if (!mayRetry()) throw new TypeError("a superseded read is not sent again");
  }
}

/**
 * One try of a read: it ends when the caller aborts, or unanswered at READ_ATTEMPT_DEADLINE_MS. A
 * failed try stops listening to the caller at once; an answered one when its `done` runs, since
 * the caller (`idle` in a page) may outlive every read.
 */
function fetchReadAttempt(
  send: InvocationFetch,
  url: string,
  init: RequestInit,
  caller: AbortSignal | undefined,
): Promise<ReadAnswer> {
  const attempt = new AbortController();
  const abort = () => attempt.abort(caller?.reason);
  const done = () => caller?.removeEventListener("abort", abort);
  const timer = setTimeout(
    () => attempt.abort(new DOMException("the read got no answer in time", "TimeoutError")),
    READ_ATTEMPT_DEADLINE_MS,
  );
  return new Promise<ReadAnswer>((resolve, reject) => {
    // Settles even when the carrier ignores its signal.
    attempt.signal.addEventListener("abort", () => reject(attempt.signal.reason), { once: true });
    if (caller?.aborted) abort();
    else caller?.addEventListener("abort", abort, { once: true });
    send(url, { ...init, signal: attempt.signal }).then(
      (response) => resolve({ response, done }),
      reject,
    );
  }).then(
    (answer) => {
      clearTimeout(timer);
      return answer;
    },
    (error: unknown) => {
      clearTimeout(timer);
      done();
      throw error;
    },
  );
}

/** Waits `ms`; rejects at once when `signal` aborts. */
function abortableDelay(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

/** Exact Solid RC5 path-addressed JSON adapter over an injected browser carrier. */
export function createHttpInvocationTransport(options: {
  readonly fetch: InvocationFetch;
  /** Refuse a new call before installed client adapters inspect or prepare its request. */
  readonly preflight?: () => InvocationRefusal | null;
  /** Captured at each query send; checked before headers and decoded data reach runtime hooks. */
  readonly queryPublicationGuard?: () => () => boolean;
}): InvocationTransportPort {
  if (typeof options?.fetch !== "function") {
    throw new TypeError("server-function transport requires an injected fetch capability");
  }
  const clientAdapters: Array<{
    readonly adapter: SolidServerFunctionClientAdapter;
  }> = [];
  const installSolidServerFunctionClient: NonNullable<
    InvocationTransportPort["installSolidServerFunctionClient"]
  > = (adapter) => {
    if (
      adapter === null ||
      typeof adapter !== "object" ||
      (adapter.prepareRequest !== undefined && typeof adapter.prepareRequest !== "function") ||
      (adapter.responseHandler !== undefined &&
        (adapter.responseHandler === null ||
          typeof adapter.responseHandler !== "object" ||
          typeof adapter.responseHandler.handle !== "function" ||
          (adapter.responseHandler.capture !== undefined &&
            typeof adapter.responseHandler.capture !== "function"))) ||
      (adapter.deliverUnclaimedFlight !== undefined &&
        typeof adapter.deliverUnclaimedFlight !== "function")
    ) {
      throw new TypeError("server-function client adapter installation refused");
    }
    const entry = { adapter };
    clientAdapters.push(entry);
    let live = true;
    return () => {
      if (!live) return;
      live = false;
      const index = clientAdapters.indexOf(entry);
      if (index !== -1) clientAdapters.splice(index, 1);
    };
  };
  const accept: InvocationTransportPort["accept"] = () =>
    Promise.resolve(preAcceptProtocolRefusal());
  const sendServerReference = async <Args extends readonly unknown[], Result>(
    input: {
      readonly serverReferenceId: string;
      readonly transport?: "operation" | "query";
      readonly args: Args;
      readonly signal: AbortSignal;
      readonly correlationToken?: string;
    },
    resolveOnly = false,
    recovery = false,
  ): Promise<InvocationCorrelationResolution<Result>> => {
    const correlationHeader =
      input.correlationToken === undefined
        ? undefined
        : encodeSubmissionCorrelationHeader(input.correlationToken);
    if (
      input.correlationToken !== undefined &&
      (input.transport === "query" || correlationHeader === undefined)
    ) {
      return Object.freeze({ state: "response", acceptance: preAcceptProtocolRefusal() });
    }
    if (resolveOnly && input.correlationToken === undefined) {
      return Object.freeze({ state: "response", acceptance: preAcceptProtocolRefusal() });
    }
    // Correlation recovery is for an already-sent action and must remain available while new
    // calls are gated. For a new call, close before query adapters can race a successor binding.
    const preflight = recovery ? null : (options.preflight?.() ?? null);
    if (preflight !== null) return Object.freeze({ state: "response", acceptance: preflight });
    const instance = `server-function:${nextServerFunctionInstance++}`;
    const method = input.transport === "query" ? "GET" : "POST";
    const mayPublishQuery = method === "GET" ? options.queryPublicationGuard?.() : undefined;
    const trailing = input.args[input.args.length - 1];
    const nativeForm =
      method === "POST" &&
      input.args.length > 0 &&
      (trailing instanceof FormData || trailing instanceof URLSearchParams)
        ? trailing
        : undefined;
    const leadingArgs = nativeForm === undefined ? input.args : input.args.slice(0, -1);
    const encoded = encodeTransportTupleJson(leadingArgs);
    if (!encoded.ok)
      return Object.freeze({ state: "response", acceptance: preAcceptProtocolRefusal() });
    const encodedArgs = encoded.body;
    const functionPath = `/_server/data/${encodeURIComponent(input.serverReferenceId)}`;
    const url =
      method === "GET"
        ? `${functionPath}?args=${encodeURIComponent(encodedArgs)}`
        : nativeForm !== undefined && leadingArgs.length > 0
          ? `${functionPath}?args=${encodeURIComponent(encodedArgs)}`
          : functionPath;
    const adapters = recovery ? [] : clientAdapters.map((entry) => entry.adapter);
    const meta = input.transport === "query" ? Object.freeze({ method: "GET" }) : Object.freeze({});
    const captured = adapters.map((adapter) =>
      adapter.responseHandler?.capture?.({
        id: input.serverReferenceId,
        meta,
      }),
    );
    let init: RequestInit = {
      method,
      credentials: "same-origin",
      headers: {
        "x-server-function-instance": instance,
        ...(encoded.codec === undefined ? {} : { [TRANSPORT_CODEC_HEADER]: encoded.codec }),
        ...(correlationHeader === undefined
          ? {}
          : {
              [SUBMISSION_CORRELATION_HEADER]: correlationHeader,
            }),
        ...(resolveOnly ? { "x-karst-correlation-resolve": "1" } : {}),
        ...(nativeForm instanceof FormData
          ? { "x-server-function-format": "2" }
          : nativeForm instanceof URLSearchParams
            ? {
                "content-type": "application/x-www-form-urlencoded",
                "x-server-function-format": "3",
              }
            : method === "POST"
              ? {
                  "content-type": "application/json",
                  "x-server-function-format": "8",
                }
              : {}),
      },
      ...(nativeForm !== undefined
        ? { body: nativeForm }
        : method === "POST"
          ? { body: encodedArgs }
          : {}),
      signal: input.signal,
    };
    try {
      let checkedQueryKey: string | null = null;
      let checkedCoverage: string | null = null;
      let checkedActiveKeys: string | null = null;
      for (let index = 0; index < adapters.length; index += 1) {
        const adapter = adapters[index]!;
        const prepared = await adapter.prepareRequest?.(init, {
          id: input.serverReferenceId,
          meta,
          captured: captured[index],
        });
        if (prepared !== undefined) init = prepared;
        const preparedHeaders = new Headers(init.headers);
        if (checkedQueryKey === null) checkedQueryKey = preparedHeaders.get("x-karst-query-key");
        else if (preparedHeaders.get("x-karst-query-key") !== checkedQueryKey) {
          return Object.freeze({ state: "response", acceptance: preAcceptProtocolRefusal() });
        }
        if (checkedCoverage === null)
          checkedCoverage = preparedHeaders.get("x-karst-query-coverage");
        else if (preparedHeaders.get("x-karst-query-coverage") !== checkedCoverage) {
          return Object.freeze({ state: "response", acceptance: preAcceptProtocolRefusal() });
        }
        if (checkedActiveKeys === null)
          checkedActiveKeys = preparedHeaders.get(ACTIVE_QUERY_KEYS_HEADER);
        else if (preparedHeaders.get(ACTIVE_QUERY_KEYS_HEADER) !== checkedActiveKeys) {
          return Object.freeze({ state: "response", acceptance: preAcceptProtocolRefusal() });
        }
      }
      const headers = new Headers(init.headers);
      if (
        (correlationHeader !== undefined &&
          headers.get(SUBMISSION_CORRELATION_HEADER) !== correlationHeader) ||
        (resolveOnly && headers.get("x-karst-correlation-resolve") !== "1") ||
        headers.get(TRANSPORT_CODEC_HEADER) !== (encoded.codec ?? null) ||
        init.method !== method
      ) {
        return Object.freeze({ state: "response", acceptance: preAcceptProtocolRefusal() });
      }
    } catch {
      return Object.freeze({ state: "response", acceptance: preAcceptProtocolRefusal() });
    }
    // Each query read handed to the fetch; the live query coordinators count why at `capture`
    // (`query-read.<reason>`), before a `prepareRequest` refusal.
    if (method === "GET") workCount("client-runtime.query-read.sent");
    let response: Response;
    /** Stops an answered read's try following the caller's abort, once its body is read. */
    let readDone: (() => void) | undefined;
    try {
      if (method === "GET") {
        const answer = await fetchRead(
          options.fetch,
          url,
          init,
          () => mayPublishQuery?.() !== false,
        );
        response = answer.response;
        readDone = answer.done;
      } else response = await options.fetch(url, init);
    } catch {
      return Object.freeze({ state: "response", acceptance: unknownOutcomeProtocolRefusal() });
    }
    try {
      if (mayPublishQuery?.() === false) throw new TypeError("stale query response was fenced");
      response = withSolidRedirect(response, url);
      let flightDelivered = false;
      for (let index = 0; index < adapters.length; index += 1) {
        if (
          adapters[index]?.responseHandler?.handle(response, {
            id: input.serverReferenceId,
            meta,
            args: [...input.args],
            context: captured[index],
          }) === true
        )
          flightDelivered = true;
      }
      // `unknown` on a send too: the outcome stays open, and failing it would invite a second run.
      const state = response.headers.get("x-karst-correlation-state");
      if (state === "unknown" || (recovery && state === "refused")) {
        return Object.freeze({ state });
      }
      const decoded = await readSolidJson(
        response,
        input.transport === "query" ? "query" : "operation",
      );
      if (mayPublishQuery?.() === false) throw new TypeError("stale query response was fenced");
      for (let index = 0; index < adapters.length; index += 1) {
        adapters[index]?.responseHandler?.decoded?.(response, {
          id: input.serverReferenceId,
          meta,
          args: [...input.args],
          context: captured[index],
          payload: decoded.payload,
          result: decoded.result,
        });
      }
      // Solid applies a mutation response's flight metadata (`X-Revalidate`) before the call
      // observes its result, with or without collected data. A direct call or a recovered
      // response has no single-flight frame, so the newest installed delivery applies it.
      if (method === "POST" && !flightDelivered) {
        for (let index = clientAdapters.length - 1; index >= 0; index -= 1) {
          const deliver = clientAdapters[index]!.adapter.deliverUnclaimedFlight;
          if (deliver === undefined) continue;
          await deliver(response);
          break;
        }
      }
      return Object.freeze({
        state: "response",
        acceptance: decodedSolidAcceptance<Result>(response, decoded.result),
      });
    } catch {
      if (input.correlationToken !== undefined) {
        return Object.freeze({ state: "response", acceptance: unknownOutcomeProtocolRefusal() });
      }
      const invocationId = responseInvocationId(response);
      return Object.freeze({
        state: "response",
        acceptance:
          invocationId === undefined
            ? response.headers.has("x-server-function-error")
              ? preAcceptProtocolRefusal()
              : unknownOutcomeProtocolRefusal()
            : acceptedProtocolFailure<Result>(invocationId),
      });
    } finally {
      readDone?.();
    }
  };
  const acceptServerReference: NonNullable<
    InvocationTransportPort["acceptServerReference"]
  > = async <Args extends readonly unknown[], Result>(input: {
    readonly serverReferenceId: string;
    readonly transport?: "operation" | "query";
    readonly args: Args;
    readonly signal: AbortSignal;
    readonly correlationToken?: string;
  }) => {
    const result = await sendServerReference<Args, Result>(input);
    if (result.state === "response") return result.acceptance;
    return result.state === "unknown"
      ? unknownOutcomeProtocolRefusal()
      : preAcceptProtocolRefusal();
  };
  const resolveServerReference: NonNullable<
    InvocationTransportPort["resolveServerReference"]
  > = async <Args extends readonly unknown[], Result>(input: {
    readonly serverReferenceId: string;
    readonly transport: "operation";
    readonly args: Args;
    readonly signal: AbortSignal;
    readonly correlationToken: string;
    readonly retransmit?: boolean;
  }) => sendServerReference<Args, Result>(input, input.retransmit !== true, true);
  return createInvocationTransportPort(
    accept,
    acceptServerReference,
    installSolidServerFunctionClient,
    resolveServerReference,
  );
}
