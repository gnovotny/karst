import { validateAndFreeze } from "../index";

import type {
  QueryContract,
  QueryProducerEvent,
  QueryProducerPort,
  QueryProducerSubscription,
  QuerySnapshotOfferResult,
} from "./contracts";
import {
  producerFault,
  sanitizeProducerFailure,
  type QueryFailure,
  type SanitizedQueryFault,
} from "./failure";
import { admitChangeCursor, cursorReaches, type ChangeCursor } from "./change-stream";
import type { QueryEntryKey } from "./identity";
import {
  failedQueryState,
  PENDING_QUERY_STATE,
  readyQueryState,
  staleQueryState,
  type QueryState,
} from "./state";

export interface QueryEntrySubscriber {
  readonly publishEntryState: (entry: QueryEntry, attachment: number, state: QueryState) => void;
  readonly retireEntry: (entry: QueryEntry, attachment: number) => void;
}

export interface QueryEntryHost {
  readonly nextGeneration: () => number;
  readonly producer: QueryProducerPort;
  readonly reportFault: (fault: SanitizedQueryFault) => void;
  readonly protectEntryForReplacement: (entry: QueryEntry, owner: string) => void;
  readonly removeEmptyEntry: (entry: QueryEntry) => void;
}

interface SubscriberRecord {
  readonly subscriber: QueryEntrySubscriber;
  readonly attachment: number;
}

export class QueryEntry {
  readonly key: QueryEntryKey;
  readonly contract: QueryContract;
  readonly contractEncoding: string;
  readonly arguments: readonly unknown[];

  #host: QueryEntryHost;
  #subscribers = new Map<string, SubscriberRecord>();
  #state: QueryState = PENDING_QUERY_STATE;
  #value: unknown;
  /** Stream head paired with `#value`; undefined when its freshness is unknown. */
  #head: ChangeCursor | undefined;
  #error: QueryFailure | undefined;
  #generation = 0;
  #lastOfferedSequence = 0;
  #accepting = false;
  #refetchInFlight = false;
  #subscription: QueryProducerSubscription | undefined;
  #closed = false;
  /** Closed because its last subscriber left, as opposed to a scope retirement. */
  #departed = false;
  #commitReaders = new Map<(result: QuerySnapshotOfferResult) => void, number>();
  /** Whether the current generation's producer has delivered a value yet. */
  #producerDelivered = false;
  /** Commit observers waiting for an in-flight read that may land at or past their head. */
  #coverReaders = new Map<(result: QuerySnapshotOfferResult) => void, ChangeCursor>();

  constructor(input: {
    readonly key: QueryEntryKey;
    readonly contract: QueryContract;
    readonly contractEncoding: string;
    readonly arguments: readonly unknown[];
    readonly host: QueryEntryHost;
  }) {
    this.key = input.key;
    this.contract = input.contract;
    this.contractEncoding = input.contractEncoding;
    this.arguments = input.arguments;
    this.#host = input.host;
  }

  addSubscriber(subscriberKey: string, subscriber: QueryEntrySubscriber, attachment: number): void {
    if (this.#closed || this.#subscribers.has(subscriberKey)) {
      throw new Error("query entry subscriber invariant");
    }
    this.#subscribers.set(subscriberKey, { subscriber, attachment });
    subscriber.publishEntryState(this, attachment, this.#state);
  }

  start(): void {
    if (this.#closed || this.#generation !== 0) return;
    this.#openGeneration(false);
  }

  removeSubscriber(subscriberKey: string, replacementOwner?: string): void {
    this.#subscribers.delete(subscriberKey);
    if (replacementOwner !== undefined) {
      this.#host.protectEntryForReplacement(this, replacementOwner);
    }
    if (this.#subscribers.size === 0) this.#host.removeEmptyEntry(this);
  }

  /** Runtime-owned finalization after any subscriber-replacement window. */
  closeIfEmpty(): boolean {
    if (this.#subscribers.size !== 0) return false;
    if (!this.#closed) this.#closeAndErase(false);
    return true;
  }

  /**
   * `afterCommit` reads again even while a refetch is in flight: that read may have opened before
   * the commit, so it cannot stand in for a post-commit read.
   */
  refetch(afterCommit = false): boolean {
    if (
      this.#closed ||
      (this.#refetchInFlight && !afterCommit) ||
      (this.#error !== undefined && !this.#error.retryable)
    ) {
      return false;
    }
    this.#openGeneration(true, afterCommit);
    return true;
  }

  /** A post-commit read, only while the current generation's producer has not delivered or has failed since. */
  readAgainUnsettled(): void {
    if (!this.#producerDelivered || this.#error !== undefined) this.refetch(true);
  }

  /**
   * Observe a read of this exact entry that shows a known mutation commit. With `head`, the
   * commit's paired stream head, a value paired at or past it already shows the commit, and a
   * read in flight is awaited before another starts: only its paired head can prove it read
   * after the commit. Without such evidence a new post-commit read starts.
   */
  refreshAfterCommit(
    complete: (result: QuerySnapshotOfferResult) => void,
    head?: ChangeCursor,
  ): () => void {
    if (this.#departed) {
      complete(Object.freeze({ status: "departed" }));
      return () => undefined;
    }
    if (this.#closed || (this.#error !== undefined && !this.#error.retryable)) {
      complete(Object.freeze({ status: "refused", fault: producerFault({ phase: "fence" }) }));
      return () => undefined;
    }
    const dispose = (): void => {
      this.#commitReaders.delete(complete);
      this.#coverReaders.delete(complete);
    };
    if (head !== undefined) {
      if (
        this.#value !== undefined &&
        this.#error === undefined &&
        cursorReaches(this.#head, head)
      ) {
        complete(Object.freeze({ status: "installed" }));
        return () => undefined;
      }
      if (this.#accepting && !this.#producerDelivered) {
        this.#coverReaders.set(complete, head);
        return dispose;
      }
    }
    this.#forceCommitRead([complete]);
    return dispose;
  }

  /**
   * A generation already in flight may have read before the commit. Only a producer started
   * after this point can complete these observers.
   */
  #forceCommitRead(completes: readonly ((result: QuerySnapshotOfferResult) => void)[]): void {
    if (completes.length === 0) return;
    if (this.#closed || (this.#error !== undefined && !this.#error.retryable)) {
      for (const complete of completes) {
        complete(Object.freeze({ status: "refused", fault: producerFault({ phase: "fence" }) }));
      }
      return;
    }
    for (const complete of completes) this.#commitReaders.set(complete, this.#generation);
    this.refetch(true);
  }

  /**
   * Settle the observers awaiting an in-flight read. `delivered` is that read's outcome: a value
   * at or past an observer's head completes it; an older or unpaired value, or a failed read,
   * leaves it to a new post-commit read. An offer is not the awaited read: it only completes.
   */
  #settleCoverReaders(delivered: "producer" | "offer" | "failed"): void {
    if (this.#coverReaders.size === 0) return;
    const unproven: Array<(result: QuerySnapshotOfferResult) => void> = [];
    for (const [complete, head] of [...this.#coverReaders]) {
      if (delivered !== "failed" && this.#error === undefined && cursorReaches(this.#head, head)) {
        this.#coverReaders.delete(complete);
        complete(Object.freeze({ status: "installed" }));
      } else if (delivered !== "offer") {
        this.#coverReaders.delete(complete);
        unproven.push(complete);
      }
    }
    this.#forceCommitRead(unproven);
  }

  #completeCommitReaders(result: QuerySnapshotOfferResult): void {
    for (const [complete, beforeGeneration] of [...this.#commitReaders]) {
      if (result.status === "installed" && this.#generation <= beforeGeneration) continue;
      this.#commitReaders.delete(complete);
      complete(result);
    }
  }

  retire(): void {
    if (this.#closed) return;
    for (const record of [...this.#subscribers.values()]) {
      record.subscriber.retireEntry(this, record.attachment);
    }
    this.#subscribers.clear();
    this.#closeAndErase(true);
  }

  activeGeneration(): number | undefined {
    return this.#closed || !this.#accepting ? undefined : this.#generation;
  }

  offerSnapshot(input: {
    readonly generation: number;
    readonly sequence: number;
    readonly value: unknown;
    readonly head?: ChangeCursor;
  }): QuerySnapshotOfferResult {
    if (this.#departed) return Object.freeze({ status: "departed" });
    if (
      this.#closed ||
      !this.#accepting ||
      input.generation !== this.#generation ||
      input.sequence <= this.#lastOfferedSequence
    ) {
      return Object.freeze({ status: "superseded" });
    }
    const result = this.#installAuthoritative({
      authority: "server-committed",
      completeness: "complete",
      value: input.value,
      head: input.head,
    });
    if (result.status === "installed") {
      this.#lastOfferedSequence = input.sequence;
      this.#settleCoverReaders("offer");
    }
    return result;
  }

  #openGeneration(refetch: boolean, afterCommit = false): void {
    if (refetch) this.#refetchInFlight = true;
    this.#fenceAndDisposeCurrent();
    if (this.#closed) {
      this.#refetchInFlight = false;
      return;
    }

    this.#generation = this.#host.nextGeneration();
    this.#lastOfferedSequence = 0;
    this.#accepting = true;
    this.#producerDelivered = false;
    this.#state =
      this.#value === undefined ? PENDING_QUERY_STATE : staleQueryState(this.#value, this.#error);
    this.#publish();

    const generation = this.#generation;
    let opened: QueryProducerSubscription;
    try {
      opened = this.#host.producer.open(
        Object.freeze({
          versionId: this.key.versionId,
          arguments: this.arguments,
          encodedArguments: this.key.encodedArguments,
          scope: this.key.scope,
          generation,
          ...(afterCommit ? { afterCommit: true as const } : {}),
        }),
        Object.freeze({
          publish: (event: QueryProducerEvent) => {
            this.#receive(event);
          },
        }),
      );
    } catch {
      this.#quarantine(producerFault({ phase: "producer", generation }));
      return;
    }

    if (opened === null || typeof opened !== "object" || typeof opened.dispose !== "function") {
      this.#quarantine(producerFault({ phase: "producer", generation }));
      return;
    }
    if (this.#closed || !this.#accepting || this.#generation !== generation) {
      this.#disposeHandle(opened, generation);
      return;
    }
    this.#subscription = opened;
  }

  #receive(event: QueryProducerEvent): void {
    if (
      this.#closed ||
      !this.#accepting ||
      event === null ||
      typeof event !== "object" ||
      event.generation !== this.#generation
    ) {
      return;
    }

    if (event.type === "snapshot" || event.type === "delta") {
      const installed = this.#installAuthoritative(event);
      if (
        installed.status === "installed" &&
        this.#state.status === "ready" &&
        event.generation === this.#generation
      ) {
        this.#producerDelivered = true;
        this.#completeCommitReaders(installed);
        this.#settleCoverReaders("producer");
      }
      return;
    }

    if (event.type === "disconnect") {
      this.#state =
        this.#value === undefined
          ? this.#error === undefined
            ? PENDING_QUERY_STATE
            : failedQueryState(this.#error)
          : staleQueryState(this.#value, this.#error);
      this.#publish();
      return;
    }

    if (event.type === "failure") {
      this.#error = sanitizeProducerFailure(event.failure, this.#generation);
      this.#refetchInFlight = false;
      this.#state =
        this.#value === undefined
          ? failedQueryState(this.#error)
          : staleQueryState(this.#value, this.#error);
      this.#publish();
      if (event.generation === this.#generation) {
        this.#completeCommitReaders(
          Object.freeze({
            status: "refused",
            fault: producerFault({ phase: "producer", generation: this.#generation }),
          }),
        );
        this.#settleCoverReaders("failed");
      }
      return;
    }

    this.#quarantine(producerFault({ phase: "producer", generation: this.#generation }));
  }

  #installAuthoritative(event: {
    readonly authority: unknown;
    readonly completeness: unknown;
    readonly value: unknown;
    readonly head?: unknown;
  }): QuerySnapshotOfferResult {
    if (event.authority !== "server-committed" || event.completeness !== "complete") {
      const fault = producerFault({
        phase: "adapter",
        generation: this.#generation,
      });
      this.#quarantine(fault);
      return Object.freeze({ status: "refused", fault });
    }
    let validated: ReturnType<typeof validateAndFreeze>;
    try {
      validated = validateAndFreeze(event.value, this.contract.result);
    } catch {
      validated = {
        ok: false,
        failure: Object.freeze({ reason: "invalid-result-contract" }),
      };
    }
    if (!validated.ok) {
      const fault = producerFault({
        phase: "adapter",
        generation: this.#generation,
      });
      this.#quarantine(fault);
      return Object.freeze({ status: "refused", fault });
    }
    this.#value = validated.value;
    // Unpaired or malformed evidence is unknown freshness, never proof.
    this.#head = event.head === undefined ? undefined : admitChangeCursor(event.head);
    this.#error = undefined;
    this.#refetchInFlight = false;
    this.#state = readyQueryState(validated.value);
    this.#publish();
    return Object.freeze({ status: "installed" });
  }

  #quarantine(fault: SanitizedQueryFault): void {
    const generation = this.#generation;
    this.#accepting = false;
    this.#refetchInFlight = false;
    this.#error = fault;
    this.#state =
      this.#value === undefined ? failedQueryState(fault) : staleQueryState(this.#value, fault);
    const handle = this.#subscription;
    this.#subscription = undefined;
    if (handle !== undefined) this.#disposeHandle(handle, generation);
    this.#host.reportFault(fault);
    this.#publish();
    if (generation === this.#generation && !this.#accepting) {
      this.#completeCommitReaders(Object.freeze({ status: "refused", fault }));
      this.#settleCoverReaders("failed");
    }
  }

  #publish(): void {
    for (const record of [...this.#subscribers.values()]) {
      record.subscriber.publishEntryState(this, record.attachment, this.#state);
    }
  }

  #fenceAndDisposeCurrent(): void {
    this.#accepting = false;
    const handle = this.#subscription;
    this.#subscription = undefined;
    if (handle !== undefined) {
      this.#disposeHandle(handle, this.#generation);
    }
  }

  #disposeHandle(handle: QueryProducerSubscription, generation: number): void {
    try {
      handle.dispose();
    } catch {
      this.#host.reportFault(producerFault({ phase: "dispose", generation }));
    }
  }

  #closeAndErase(retiring: boolean): void {
    this.#closed = true;
    this.#departed = !retiring;
    this.#fenceAndDisposeCurrent();
    this.#value = undefined;
    this.#head = undefined;
    this.#error = undefined;
    this.#refetchInFlight = false;
    this.#lastOfferedSequence = 0;
    this.#state = PENDING_QUERY_STATE;
    if (!retiring) this.#subscribers.clear();
    const closed = retiring
      ? Object.freeze({ status: "refused" as const, fault: producerFault({ phase: "fence" }) })
      : Object.freeze({ status: "departed" as const });
    this.#completeCommitReaders(closed);
    for (const complete of [...this.#coverReaders.keys()]) {
      this.#coverReaders.delete(complete);
      complete(closed);
    }
  }
}
