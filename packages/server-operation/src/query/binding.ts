import type { ValidationFailure } from "../index";

import type { ActiveQuerySnapshotCapture, QueryContract, QuerySnapshotTarget } from "./contracts";
import type { QueryEntry, QueryEntrySubscriber } from "./entry";
import type { SanitizedQueryFault } from "./failure";
import type { QueryScopeId, QuerySubscriberIdentity } from "./identity";
import { AttachmentFence } from "./producer-generation";
import { currentQueryValue, UNRESOLVED_QUERY_STATE, type QueryState } from "./state";

export interface QuerySelection<
  Args extends readonly unknown[] = readonly unknown[],
  Result = unknown,
> {
  readonly contract: QueryContract<Args, Result>;
  readonly arguments: Args;
  readonly scope: QueryScopeId;
}

export type QuerySelectResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly failure: ValidationFailure }
  | { readonly ok: false; readonly fault: SanitizedQueryFault };

export type QueryStateListener<Result = unknown> = (state: QueryState<Result>) => void;

export interface QueryBinding<Result = unknown> {
  readonly identity: QuerySubscriberIdentity;
  readonly select: <Args extends readonly unknown[]>(
    selection: QuerySelection<Args, Result> | undefined,
  ) => QuerySelectResult;
  readonly state: () => QueryState<Result>;
  readonly value: () => Result | undefined;
  readonly latest: () => Result | undefined;
  readonly error: () => QueryState<Result>["error"];
  readonly onStateChange: (listener: QueryStateListener<Result>) => () => void;
  readonly refetch: () => boolean;
  /** Capture this binding's exact active generation before mutation dispatch. */
  readonly captureSnapshotTarget: () => QuerySnapshotTarget | undefined;
  /** Capture the same target together with its exact validated active key. */
  readonly captureActiveSnapshot: () => ActiveQuerySnapshotCapture | undefined;
  readonly dispose: () => void;
}

export interface BindingRuntimePort {
  readonly selectBinding: (
    binding: QueryBindingImpl,
    selection: QuerySelection | undefined,
  ) => QuerySelectResult;
  readonly refetchBinding: (binding: QueryBindingImpl) => boolean;
  readonly captureSnapshotTarget: (binding: QueryBindingImpl) => QuerySnapshotTarget | undefined;
  readonly captureActiveSnapshot: (
    binding: QueryBindingImpl,
  ) => ActiveQuerySnapshotCapture | undefined;
  readonly disposeBinding: (binding: QueryBindingImpl) => void;
}

export class QueryBindingImpl implements QueryBinding, QueryEntrySubscriber {
  readonly identity: QuerySubscriberIdentity;
  readonly subscriberKey: string;

  #runtime: BindingRuntimePort;
  #fence = new AttachmentFence();
  #entry: QueryEntry | undefined;
  #state: QueryState = UNRESOLVED_QUERY_STATE;
  #listeners = new Set<QueryStateListener>();
  #stateRevision = 0;
  #disposed = false;

  constructor(input: {
    readonly identity: QuerySubscriberIdentity;
    readonly subscriberKey: string;
    readonly runtime: BindingRuntimePort;
  }) {
    this.identity = Object.freeze({ ...input.identity });
    this.subscriberKey = input.subscriberKey;
    this.#runtime = input.runtime;
  }

  select(selection: QuerySelection | undefined): QuerySelectResult {
    return this.#runtime.selectBinding(this, selection);
  }

  state(): QueryState {
    return this.#state;
  }

  value(): unknown {
    return currentQueryValue(this.#state);
  }

  latest(): unknown {
    return this.#state.latest;
  }

  error(): QueryState["error"] {
    return this.#state.error;
  }

  onStateChange(listener: QueryStateListener): () => void {
    if (this.#disposed) return () => undefined;
    this.#listeners.add(listener);
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      this.#listeners.delete(listener);
    };
  }

  refetch(): boolean {
    return this.#runtime.refetchBinding(this);
  }

  captureSnapshotTarget(): QuerySnapshotTarget | undefined {
    return this.#runtime.captureSnapshotTarget(this);
  }

  captureActiveSnapshot(): ActiveQuerySnapshotCapture | undefined {
    return this.#runtime.captureActiveSnapshot(this);
  }

  dispose(): void {
    this.#runtime.disposeBinding(this);
  }

  isDisposed(): boolean {
    return this.#disposed;
  }

  currentEntry(): QueryEntry | undefined {
    return this.#entry;
  }

  attachEntry(entry: QueryEntry): number {
    const attachment = this.#fence.advance();
    this.#entry = entry;
    this.#setState(PENDING_STATE, false);
    return attachment;
  }

  detachEntry(notify = true): QueryEntry | undefined {
    const old = this.#entry;
    this.#fence.advance();
    this.#entry = undefined;
    this.#setState(UNRESOLVED_QUERY_STATE, notify);
    return old;
  }

  markDisposed(): void {
    this.#disposed = true;
    this.#listeners.clear();
    this.detachEntry(false);
  }

  publishEntryState(entry: QueryEntry, attachment: number, state: QueryState): void {
    if (!this.#disposed && this.#entry === entry && this.#fence.isCurrent(attachment)) {
      this.#setState(state);
    }
  }

  retireEntry(entry: QueryEntry, attachment: number): void {
    if (!this.#disposed && this.#entry === entry && this.#fence.isCurrent(attachment)) {
      this.detachEntry();
    }
  }

  #setState(state: QueryState, notify = true): void {
    if (this.#state === state) return;
    this.#state = state;
    this.#stateRevision += 1;
    if (!notify || this.#disposed) return;

    const revision = this.#stateRevision;
    for (const listener of [...this.#listeners]) {
      if (this.#disposed || this.#stateRevision !== revision) break;
      if (!this.#listeners.has(listener)) continue;
      try {
        listener(state);
      } catch {
        // State observation is owner-local and never becomes query authority.
      }
    }
  }
}

const PENDING_STATE: QueryState = Object.freeze({
  status: "pending",
  latest: undefined,
  error: undefined,
});
