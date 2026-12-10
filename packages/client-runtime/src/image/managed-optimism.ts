import { createEffect } from "solid-js";
import type {
  NativeOptimisticTerm,
  NativeServerIdentitiesV1,
  OptimisticMappingV1,
} from "@karst/atlas";
import {
  decodeOperationResult,
  encodeTransportTuple,
  revalidateSelectionMatcher,
} from "@karst/server-operation";

import type { SubmissionId } from "../index";
import type {
  ManagedActionDispatchEvent,
  AdmittedServerOperationRuntime,
} from "./admitted-server-operation";
import { type ManagedView, createLiveQueryRefreshCoordinator } from "./live-query-refresh";

const PROVIDER = Symbol.for("karst.reactive-data.provider.v1");
type Coordinator = ReturnType<typeof createLiveQueryRefreshCoordinator>;
type PublicQuery = ((...args: never[]) => unknown) & {
  readonly key: string;
  readonly keyFor: (...args: never[]) => string;
};
type Prediction =
  | {
      readonly op: "set";
      readonly key: unknown;
      readonly fields: Readonly<Record<string, unknown>>;
    }
  | { readonly op: "add"; readonly by: unknown; readonly key?: unknown; readonly field?: string }
  | { readonly op: "remove"; readonly key: unknown }
  | {
      readonly op: "insert";
      readonly row: Readonly<Record<string, unknown>>;
      readonly resultKey: { readonly path: readonly string[]; readonly optional: boolean };
    };
type Sink = Readonly<{
  reportCapacity(input: {
    readonly axis: "coverage-tokens" | "coverage-bytes" | "request-header-bytes";
    readonly actual: number;
    readonly limit: number;
  }): void;
  reportPredictionFault(input: {
    readonly mapping: string;
    readonly operation: number;
    readonly reason:
      | "invalid-record"
      | "invalid-key"
      | "invalid-result-key"
      | "missing-field"
      | "field-type"
      | "non-finite-delta"
      | "numeric-overflow";
    readonly message: string;
  }): void;
  dispatch(input: {
    readonly token: string;
    readonly submission: number;
    readonly sequence: number;
    readonly mapping: string;
    readonly operations: readonly Prediction[];
  }): boolean;
  outcome(token: string, status: "awaiting-data" | "outcome-unknown" | "failed"): void;
  base(input: {
    readonly value: unknown;
    readonly head: { readonly streamId: string; readonly position: string };
    readonly rosterRevision: number;
    readonly roster: readonly string[];
    readonly coverage:
      | readonly (
          | { readonly token: string; readonly status: "covered"; readonly result: unknown }
          | { readonly token: string; readonly status: "uncovered" | "unknown" }
        )[]
      | null;
    readonly coverageFault?: {
      readonly axis: "coverage-bytes" | "coverage-tokens" | "request-header-bytes";
      readonly actual: number;
      readonly limit: number;
    };
  }): { readonly accepted: boolean; readonly retired: readonly string[] };
  reset: () => void;
}>;
type Binding = ManagedView & {
  readonly query: PublicQuery;
  readonly args: () => readonly unknown[];
  readonly sink: Sink;
  readonly observedTokens: Set<string>;
  readonly tokenSequences: Map<string, number>;
  currentArgs: readonly unknown[];
  currentIdentity?: {
    readonly queryId: string;
    readonly encodedArguments: string;
    readonly queryKey: string;
    readonly querySiteId: string;
  };
  disposeRegistration: () => void;
  live: boolean;
};

/** One mapping's checked prediction for a submission, kept for views that mount later. */
type OutstandingGroup = Readonly<{
  mapping: string;
  querySiteId: string;
  queryId: string;
  encodedArguments: string;
  operations: readonly Prediction[];
}>;
type Outstanding = {
  readonly sequence: number;
  readonly groups: OutstandingGroup[];
  /** The committed `X-Revalidate` selection of a succeeded submission; absent means default. */
  revalidate?: string;
  /** A direct answer: no view receives flight data. */
  readonly direct?: true;
};

class ExpansionFault extends TypeError {
  constructor(
    message: string,
    readonly operation: number,
    readonly reason: "missing-field" | "invalid-record",
  ) {
    super(message);
  }
}

function evaluateTerm(term: NativeOptimisticTerm, args: readonly unknown[]): unknown {
  switch (term.kind) {
    case "literal":
      return term.value;
    case "argument": {
      let value = args[term.index];
      for (const field of term.path) {
        if (value === null || typeof value !== "object" || !Object.hasOwn(value, field)) {
          throw new ExpansionFault("optimistic argument path is absent", 0, "missing-field");
        }
        value = Reflect.get(value, field);
      }
      return value;
    }
    case "array":
      return Object.freeze(term.items.map((item) => evaluateTerm(item, args)));
    case "record":
      return Object.freeze(
        Object.fromEntries(
          Object.entries(term.fields).map(([name, item]) => [name, evaluateTerm(item, args)]),
        ),
      );
  }
}

function evaluateFields(
  fields: Readonly<Record<string, NativeOptimisticTerm>>,
  args: readonly unknown[],
): Readonly<Record<string, unknown>> {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(fields).map(([name, term]) => [name, evaluateTerm(term, args)]),
    ),
  );
}

function expand(mapping: OptimisticMappingV1, args: readonly unknown[]): readonly Prediction[] {
  return Object.freeze(
    mapping.predictions.map((prediction, operation): Prediction => {
      try {
        switch (prediction.op) {
          case "set":
            return Object.freeze({
              op: "set",
              key: evaluateTerm(prediction.key, args),
              fields: evaluateFields(prediction.fields, args),
            });
          case "add":
            return Object.freeze({
              op: "add",
              by: evaluateTerm(prediction.by, args),
              ...(prediction.key === undefined ? {} : { key: evaluateTerm(prediction.key, args) }),
              ...(prediction.field === undefined ? {} : { field: prediction.field }),
            });
          case "remove":
            return Object.freeze({ op: "remove", key: evaluateTerm(prediction.key, args) });
          case "insert":
            return Object.freeze({
              op: "insert",
              row: evaluateFields(prediction.row, args),
              resultKey: prediction.resultKey,
            });
        }
      } catch (fault) {
        throw new ExpansionFault(
          fault instanceof Error ? fault.message : "optimistic template expansion failed",
          operation,
          fault instanceof ExpansionFault ? fault.reason : "invalid-record",
        );
      }
    }),
  );
}

function encoded(args: readonly unknown[]): string | undefined {
  const result = encodeTransportTuple(args);
  return result.ok ? result.encoded : undefined;
}

/**
 * The query a mapping predicts, by source key: the query `table` serves at the mapping's query site
 * from the mapping's query reference. Mappings and table come from one release.
 */
function mappedQueryId(
  table: NativeServerIdentitiesV1,
  mapping: OptimisticMappingV1,
): string | undefined {
  return table.queries.find(
    (query) =>
      query.declarationId === mapping.querySiteId &&
      query.sourceServerReferenceId === mapping.queryServerReferenceId,
  )?.queryId;
}

/** One boot/image owns the global browser provider and dispatch listener. */
export function installGeneratedManagedOptimism(input: {
  /**
   * The current release's server identities (its mappings), read at each dispatch: a successor
   * replaces them in place. Mappings match actions by `actionProjectionId` and views by `queryId`.
   */
  readonly identities: () => NativeServerIdentitiesV1;
  readonly coordinator: Coordinator;
  readonly runtime: AdmittedServerOperationRuntime;
  /** Delivers each succeeded submission's committed selection before the ledger settles it. */
  readonly observeRevalidateSelection?: (
    listener: (submissionId: SubmissionId, selection: string) => void,
  ) => () => void;
}): () => void {
  const target = globalThis as Record<PropertyKey, unknown>;
  const predecessor = target[PROVIDER];
  if (
    predecessor === null ||
    typeof predecessor !== "object" ||
    Reflect.get(predecessor, "revision") !== 1
  ) {
    throw new Error(
      "KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN: checked reactive data provider is unavailable",
    );
  }
  const views = new Set<Binding>();
  const byToken = new Map<string, Set<Binding>>();
  const lastOutcome = new Map<string, string>();
  /**
   * Submissions a view mounted later must fold. A submission stays outstanding while its
   * outcome is pending, or after success while a live view still awaits its coverage. Failure and
   * an unknown outcome end it (no guess is shown for either).
   */
  const outstanding = new Map<string, Outstanding>();
  const liveOwners = (token: string): boolean =>
    [...(byToken.get(token) ?? [])].some((view) => view.live);
  /** The outcome a newly mounted view starts from, or undefined when the submission is not outstanding. */
  const outstandingOutcome = (token: string): "pending" | "awaiting-data" | undefined => {
    const record = input.runtime.managedActionLedger.recordForCorrelationToken(token);
    if (record?.status === "pending" && record.resolution !== "outcome-unknown") return "pending";
    if (
      (record?.status === "succeeded" ||
        (record?.status === "failed" && record.committed !== undefined)) &&
      liveOwners(token)
    )
      return "awaiting-data";
    outstanding.delete(token);
    return undefined;
  };
  /**
   * A newly mounted view (not a changed key or producer of a live one, which resets without
   * adoption) folds every outstanding submission for its exact query before its first base,
   * in submission order. The sink then accepts only a base whose coverage classifies each one:
   * covered retires it (the snapshot already includes it), uncovered replays it once.
   */
  const adoptOutstanding = (binding: Binding): void => {
    const identity = binding.currentIdentity;
    if (identity === undefined) return;
    const ordered = [...outstanding].sort(([, left], [, right]) => left.sequence - right.sequence);
    for (const [token, submission] of ordered) {
      const groups = submission.groups.filter(
        (group) =>
          group.queryId === identity.queryId &&
          group.querySiteId === identity.querySiteId &&
          group.encodedArguments === identity.encodedArguments,
      );
      if (groups.length === 0) continue;
      const outcome = outstandingOutcome(token);
      if (outcome === undefined) continue;
      if (
        !binding.sink.dispatch(
          Object.freeze({
            token,
            submission: submission.sequence,
            sequence: submission.sequence,
            mapping: groups[0]!.mapping,
            operations: Object.freeze(groups.flatMap((group) => group.operations)),
          }),
        )
      )
        continue;
      binding.tokens.add(token);
      binding.observedTokens.add(token);
      binding.tokenSequences.set(token, submission.sequence);
      const owners = byToken.get(token) ?? new Set<Binding>();
      owners.add(binding);
      byToken.set(token, owners);
      if (outcome === "awaiting-data") binding.sink.outcome(token, outcome);
    }
  };
  let active = true;

  const bindView = (
    query: PublicQuery,
    args: () => readonly unknown[],
    _options: { readonly key?: string },
    sink: Sink,
  ): (() => void) => {
    if (!active || typeof args !== "function")
      throw new Error("KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN: managed view binding refused");
    const initialArgs = Object.freeze([...args()]);
    const identity = input.coordinator.managedQueryIdentity(query, initialArgs);
    if (identity === undefined)
      throw new Error("KST_QUERY_PRODUCER_INVARIANT_BROKEN: unsupported managed query vehicle");
    let binding: Binding;
    const resetLifetime = (
      nextArgs: readonly unknown[],
      nextIdentity: Binding["currentIdentity"],
    ): void => {
      binding.disposeRegistration();
      for (const token of binding.observedTokens) {
        const owners = byToken.get(token);
        owners?.delete(binding);
        if (owners?.size === 0) byToken.delete(token);
      }
      binding.tokens.clear();
      binding.observedTokens.clear();
      binding.tokenSequences.clear();
      sink.reset();
      binding.currentArgs = nextArgs;
      binding.currentIdentity = nextIdentity;
      binding.disposeRegistration =
        nextIdentity === undefined
          ? () => undefined
          : input.coordinator.registerManagedView(query, nextArgs, binding);
    };
    binding = {
      query,
      args,
      sink,
      tokens: new Set(),
      currentArgs: initialArgs,
      currentIdentity: identity,
      observedTokens: new Set(),
      tokenSequences: new Map(),
      disposeRegistration: () => undefined,
      live: true,
      sequenceOf(token) {
        return binding.tokenSequences.get(token);
      },
      reportCapacity(capacity) {
        sink.reportCapacity(capacity);
      },
      onProducerChange() {
        if (!binding.live) return;
        resetLifetime(
          binding.currentArgs,
          input.coordinator.managedQueryIdentity(query, binding.currentArgs),
        );
      },
      acceptBase(metadata, value, roster) {
        const identity = binding.currentIdentity;
        // The coordinator checked the metadata against the reference its request was sent with.
        if (
          !binding.live ||
          identity === undefined ||
          metadata.encodedArguments !== identity.encodedArguments ||
          metadata.queryKey !== identity.queryKey
        )
          return;
        const rows =
          metadata.coverage?.rows.map((row) => {
            if (row.status !== "covered")
              return Object.freeze({ token: row.token, status: row.status });
            const decoded = decodeOperationResult(row.encodedResult);
            if (!decoded.ok)
              throw new Error("KST_QUERY_PRODUCER_INVARIANT_BROKEN: covered result is malformed");
            return Object.freeze({
              token: row.token,
              status: "covered" as const,
              result: decoded.value,
            });
          }) ?? null;
        const receipt = Object.freeze({
          value,
          head: metadata.head,
          rosterRevision: roster?.rosterRevision ?? 1,
          roster: roster?.tokens ?? Object.freeze([]),
          coverage: rows,
          ...(metadata.coverageFault === undefined
            ? {}
            : { coverageFault: metadata.coverageFault }),
        });
        const result = sink.base(receipt);
        if (result.accepted) {
          for (const token of result.retired) {
            binding.tokens.delete(token);
            binding.observedTokens.delete(token);
            binding.tokenSequences.delete(token);
            const owners = byToken.get(token);
            owners?.delete(binding);
            if (owners?.size === 0) byToken.delete(token);
          }
          if (result.retired.length > 0)
            input.coordinator.managedRosterChanged(query, binding.currentArgs);
        } else if (binding.tokens.size > 0) {
          input.coordinator.requestManagedRefresh(query, binding.currentArgs);
        }
      },
    };
    adoptOutstanding(binding);
    binding.disposeRegistration = input.coordinator.registerManagedView(
      query,
      initialArgs,
      binding,
    );
    views.add(binding);
    const dispose = () => {
      if (!binding.live) return;
      for (const token of binding.observedTokens) {
        const owners = byToken.get(token);
        owners?.delete(binding);
        if (owners?.size === 0) byToken.delete(token);
      }
      binding.tokens.clear();
      binding.observedTokens.clear();
      binding.tokenSequences.clear();
      binding.live = false;
      binding.disposeRegistration();
      views.delete(binding);
    };
    // Transparent: the server render's driver creates no counterpart, so this browser-only effect
    // must not consume a hydration id; it also observes live arguments while hydrating.
    createEffect(
      () => Object.freeze([...args()]),
      (nextArgs) => {
        const next = input.coordinator.managedQueryIdentity(query, nextArgs);
        if (
          !binding.live ||
          (next !== undefined &&
            next.queryId === binding.currentIdentity?.queryId &&
            next.encodedArguments === binding.currentIdentity?.encodedArguments &&
            next.queryKey === binding.currentIdentity?.queryKey &&
            next.querySiteId === binding.currentIdentity?.querySiteId)
        )
          return;
        resetLifetime(nextArgs, next);
      },
      { transparent: true },
    );
    return dispose;
  };

  const removeDispatch = input.runtime.installManagedDispatch(
    (event: ManagedActionDispatchEvent) => {
      const table = input.identities();
      const applicable = table.optimisticMappings.filter(
        (mapping) =>
          mapping.actionProjectionId === event.actionProjectionId &&
          mapping.actionSiteId === event.declarationSiteId,
      );
      const byView = new Map<Binding, { mapping: string; operations: Prediction[] }>();
      for (const mapping of applicable) {
        const queryId = mappedQueryId(table, mapping);
        if (queryId === undefined) continue;
        const candidates = [...views].filter(
          (view) =>
            view.live &&
            view.currentIdentity?.queryId === queryId &&
            view.currentIdentity?.querySiteId === mapping.querySiteId,
        );
        let queryArguments: string | undefined;
        try {
          const queryArgs = Object.freeze(
            mapping.queryArguments.map((term) => evaluateTerm(term, event.args)),
          );
          queryArguments = encoded(queryArgs);
          if (queryArguments === undefined)
            throw new ExpansionFault("optimistic query arguments are invalid", 0, "invalid-record");
        } catch (fault) {
          for (const view of candidates)
            view.sink.reportPredictionFault({
              mapping: mapping.mappingSiteId,
              operation: fault instanceof ExpansionFault ? fault.operation : 0,
              reason: fault instanceof ExpansionFault ? fault.reason : "invalid-record",
              message:
                fault instanceof Error ? fault.message : "optimistic query arguments are invalid",
            });
          continue;
        }
        const matching = candidates.filter(
          (view) => view.currentIdentity?.encodedArguments === queryArguments,
        );
        let operations: readonly Prediction[];
        try {
          operations = expand(mapping, event.args);
        } catch (fault) {
          for (const view of matching)
            view.sink.reportPredictionFault({
              mapping: mapping.mappingSiteId,
              operation: fault instanceof ExpansionFault ? fault.operation : 0,
              reason: fault instanceof ExpansionFault ? fault.reason : "invalid-record",
              message:
                fault instanceof Error ? fault.message : "optimistic template expansion failed",
            });
          continue;
        }
        const submission = outstanding.get(event.correlationToken) ?? {
          sequence: event.sequence,
          groups: [],
          ...(event.delivery === "direct" ? { direct: true as const } : {}),
        };
        submission.groups.push(
          Object.freeze({
            mapping: mapping.mappingSiteId,
            querySiteId: mapping.querySiteId,
            queryId,
            encodedArguments: queryArguments,
            operations,
          }),
        );
        outstanding.set(event.correlationToken, submission);
        for (const view of matching) {
          const group = byView.get(view) ?? { mapping: mapping.mappingSiteId, operations: [] };
          group.operations.push(...operations);
          byView.set(view, group);
        }
      }
      for (const [view, group] of byView) {
        if (
          !view.sink.dispatch(
            Object.freeze({
              token: event.correlationToken,
              submission: event.sequence,
              sequence: event.sequence,
              mapping: group.mapping,
              operations: Object.freeze(group.operations),
            }),
          )
        )
          continue;
        view.tokens.add(event.correlationToken);
        view.observedTokens.add(event.correlationToken);
        view.tokenSequences.set(event.correlationToken, event.sequence);
        const owners = byToken.get(event.correlationToken) ?? new Set<Binding>();
        owners.add(view);
        byToken.set(event.correlationToken, owners);
        input.coordinator.managedRosterChanged(view.query, view.currentArgs);
      }
    },
  );
  const stopSelections = input.observeRevalidateSelection?.((submissionId, selection) => {
    const token = input.runtime.managedActionLedger.record(submissionId)?.correlationToken;
    const submission = token === undefined ? undefined : outstanding.get(token);
    if (submission !== undefined) submission.revalidate = selection;
  });
  const stopLedger = input.runtime.managedActionLedger.subscribe(() => {
    for (const [token, owners] of byToken) {
      const record = input.runtime.managedActionLedger.recordForCorrelationToken(token);
      if (record === undefined) continue;
      const outcome =
        record.status === "pending"
          ? record.resolution === "outcome-unknown"
            ? "outcome-unknown"
            : undefined
          : record.status === "succeeded" || record.committed !== undefined
            ? "awaiting-data"
            : "failed";
      if (outcome === undefined || lastOutcome.get(token) === outcome) continue;
      lastOutcome.set(token, outcome);
      // A view the committed selection excluded receives no flight data, so its prediction
      // would wait on a live wake that a disjoint write never sends. Read its coverage once.
      // A direct answer gives no view flight data: each reads its coverage once.
      const settled = record.status === "succeeded" ? outstanding.get(token) : undefined;
      const selects =
        settled?.direct === true
          ? () => false
          : settled?.revalidate === undefined
            ? undefined
            : revalidateSelectionMatcher(settled.revalidate);
      for (const view of [...owners]) {
        if (!view.live) continue;
        view.sink.outcome(token, outcome);
        if (outcome === "outcome-unknown" || outcome === "failed") {
          view.tokens.delete(token);
          if (outcome === "failed") {
            view.observedTokens.delete(token);
            view.tokenSequences.delete(token);
          }
          input.coordinator.managedRosterChanged(view.query, view.currentArgs);
          input.coordinator.requestManagedRefresh(view.query, view.currentArgs);
        } else if (record.status === "failed" && record.committed !== undefined) {
          // The write is durable but its paired query installation failed. Keep
          // coverage enrollment and request a replacement base instead of rollback.
          input.coordinator.requestManagedRefresh(view.query, view.currentArgs);
        } else if (!view.tokens.has(token)) {
          view.tokens.add(token);
          input.coordinator.managedRosterChanged(view.query, view.currentArgs);
          input.coordinator.requestManagedRefresh(view.query, view.currentArgs);
        } else if (
          selects !== undefined &&
          view.currentIdentity !== undefined &&
          !selects(view.currentIdentity.queryKey)
        ) {
          input.coordinator.requestManagedRefresh(view.query, view.currentArgs);
        }
      }
      if (outcome === "failed") byToken.delete(token);
    }
    for (const token of [...outstanding.keys()]) outstandingOutcome(token);
  });
  const provider = Object.freeze({
    ...(predecessor as object),
    revision: 1 as const,
    optimism: Object.freeze({ bindView }),
  });
  target[PROVIDER] = provider;
  return () => {
    if (!active) return;
    active = false;
    stopSelections?.();
    stopLedger();
    removeDispatch();
    for (const view of [...views]) {
      view.live = false;
      view.disposeRegistration();
    }
    views.clear();
    byToken.clear();
    outstanding.clear();
    if (target[PROVIDER] === provider) target[PROVIDER] = predecessor;
  };
}
