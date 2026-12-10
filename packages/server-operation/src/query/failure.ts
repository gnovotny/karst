import { structuralCopyAndFreeze } from "../index";

/** Exact occurrence/shared-entry runtime invariant. */
export const KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN =
  "KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN" as const;

/** Authoritative producer/adapter invariant. */
export const KST_QUERY_PRODUCER_INVARIANT_BROKEN = "KST_QUERY_PRODUCER_INVARIANT_BROKEN" as const;

export const MSG_KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN =
  "query occurrence or entry runtime invariant" as const;
export const MSG_KST_QUERY_PRODUCER_INVARIANT_BROKEN =
  "authoritative query producer invariant" as const;

export type QuerySystemCode =
  | typeof KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN
  | typeof KST_QUERY_PRODUCER_INVARIANT_BROKEN;
export type QueryFaultPhase =
  | "binding"
  | "entry"
  | "scope"
  | "producer"
  | "adapter"
  | "fence"
  | "dispose";

export type QueryRepairParam =
  | string
  | number
  | boolean
  | null
  | readonly QueryRepairParam[]
  | QueryRepairParams;

export interface QueryRepairParams {
  readonly [key: string]: QueryRepairParam;
}

export interface QueryFailure {
  readonly code: string;
  /** `user` only for a read that failed on a user fault its producer refused on (`producerCauseFault`). */
  readonly fault: "system" | "user";
  readonly message: string;
  readonly retryable: boolean;
  readonly repair?: {
    readonly id: string;
    readonly params?: QueryRepairParams;
  };
}

export interface SanitizedQueryFault extends QueryFailure {
  readonly code: QuerySystemCode;
  readonly retryable: true;
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: {
      readonly phase: QueryFaultPhase;
      readonly generation?: number;
      readonly causeCode?: string;
      readonly causeMessage?: string;
      readonly causeFault?: "user" | "system";
      readonly causeQuery?: string;
    };
  };
}

const QUERY_PRODUCER_REPAIR_IDS = new Set<string>(["report-system-fault"]);

function systemFault(
  code: QuerySystemCode,
  message:
    | typeof MSG_KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN
    | typeof MSG_KST_QUERY_PRODUCER_INVARIANT_BROKEN,
  input: {
    readonly phase: QueryFaultPhase;
    readonly generation?: number;
    readonly causeCode?: string;
    readonly causeMessage?: string;
    readonly causeFault?: "user" | "system";
    readonly causeQuery?: string;
  },
): SanitizedQueryFault {
  return Object.freeze({
    code,
    fault: "system" as const,
    message,
    retryable: true as const,
    repair: Object.freeze({
      id: "report-system-fault" as const,
      params: Object.freeze({
        phase: input.phase,
        ...(input.generation === undefined ? {} : { generation: input.generation }),
        ...(input.causeCode === undefined ? {} : { causeCode: input.causeCode }),
        ...(input.causeMessage === undefined ? {} : { causeMessage: input.causeMessage }),
        ...(input.causeFault === undefined ? {} : { causeFault: input.causeFault }),
        ...(input.causeQuery === undefined ? {} : { causeQuery: input.causeQuery }),
      }),
    }),
  });
}

export function occurrenceFault(input: {
  readonly phase: "binding" | "entry" | "scope" | "fence" | "dispose";
  readonly generation?: number;
}): SanitizedQueryFault {
  return systemFault(
    KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN,
    MSG_KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN,
    input,
  );
}

export function producerFault(input: {
  readonly phase: "producer" | "adapter" | "fence" | "dispose";
  readonly generation?: number;
  /** A code the caller bounded to the `KST_` name form. A hint: authored code can name one. */
  readonly causeCode?: string;
  /** That cause's own message, as the page received it. */
  readonly causeMessage?: string;
  /** That cause's fault: a component that contains a `system` one names no authoring repair. */
  readonly causeFault?: "user" | "system";
  /** The Router name of the failed query, named only when its server function's own code failed. */
  readonly causeQuery?: string;
}): SanitizedQueryFault {
  return systemFault(
    KST_QUERY_PRODUCER_INVARIANT_BROKEN,
    MSG_KST_QUERY_PRODUCER_INVARIANT_BROKEN,
    input,
  );
}

/**
 * A read's failure on the user fault its producer refused on (a server function's coded answer,
 * such as an authored filter the database layer refused): that fault, by its own code, message
 * (`CODE: causeMessage`) and repair, with the cause params a producer fault carries. The component
 * or the server function's code caused it, not a Karst invariant, so it is not
 * KST_QUERY_PRODUCER_INVARIANT_BROKEN.
 */
export function producerCauseFault(input: {
  readonly generation: number;
  /** A code the caller bounded to the `KST_` name form. */
  readonly causeCode: string;
  readonly causeMessage?: string;
  readonly causeQuery?: string;
  /** The cause's own repair id. */
  readonly repairId: string;
}): QueryFailure {
  return Object.freeze({
    code: input.causeCode,
    fault: "user" as const,
    message:
      input.causeMessage === undefined
        ? input.causeCode
        : `${input.causeCode}: ${input.causeMessage}`,
    retryable: true,
    repair: Object.freeze({
      id: input.repairId,
      params: Object.freeze({
        phase: "adapter" as const,
        generation: input.generation,
        causeCode: input.causeCode,
        ...(input.causeMessage === undefined ? {} : { causeMessage: input.causeMessage }),
        causeFault: "user" as const,
        ...(input.causeQuery === undefined ? {} : { causeQuery: input.causeQuery }),
      }),
    }),
  });
}

const CODE_FORM = /^KST_[A-Z0-9_]+$/;
const REPAIR_ID_FORM = /^[a-z][a-z0-9-]*$/;

/**
 * Accept only a small, plain, already-sanitized producer failure. Unknown
 * exceptions, stacks, provider payloads, and extra keys never enter state.
 */
export function sanitizeProducerFailure(value: unknown, generation: number): QueryFailure {
  try {
    if (
      value !== null &&
      typeof value === "object" &&
      typeof (value as QueryFailure).code === "string" &&
      typeof (value as QueryFailure).message === "string" &&
      ((value as QueryFailure).fault === "system" ||
        ((value as QueryFailure).fault === "user" &&
          CODE_FORM.test((value as QueryFailure).code))) &&
      typeof (value as QueryFailure).retryable === "boolean"
    ) {
      const failure = value as QueryFailure;
      // A user fault keeps its own repair id (`producerCauseFault`).
      const repair =
        failure.repair !== undefined &&
        (failure.fault === "user"
          ? typeof failure.repair.id === "string" && REPAIR_ID_FORM.test(failure.repair.id)
          : QUERY_PRODUCER_REPAIR_IDS.has(failure.repair.id))
          ? Object.freeze({
              id: failure.repair.id,
              ...(failure.repair.params === undefined
                ? {}
                : {
                    params: structuralCopyAndFreeze(failure.repair.params) as QueryRepairParams,
                  }),
            })
          : undefined;
      return Object.freeze({
        code: failure.code,
        fault: failure.fault,
        message: failure.message,
        retryable: failure.retryable,
        ...(repair === undefined ? {} : { repair }),
      });
    }
  } catch {
    // Exotic values collapse to the fixed producer fault below.
  }
  return producerFault({ phase: "producer", generation });
}
