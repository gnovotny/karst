import {
  encodeTransportValue,
  encodeValidatedTuple,
  validateTransportTuple,
  type ValidationFailure,
} from "../index";

import {
  QueryBindingImpl,
  type BindingRuntimePort,
  type QueryBinding,
  type QuerySelectResult,
  type QuerySelection,
} from "./binding";
import { admitChangeCursor, type ChangeCursor } from "./change-stream";
import type {
  ActiveQuerySnapshotCapture,
  PreparedQuerySelection,
  QueryProducerPort,
  QuerySnapshotOffer,
  QuerySnapshotOfferResult,
  QuerySnapshotTarget,
} from "./contracts";
import { QueryEntry, type QueryEntryHost } from "./entry";
import { occurrenceFault, producerFault, type SanitizedQueryFault } from "./failure";
import {
  sameQueryEntryKey,
  subscriberIdentityKey,
  type QueryEntryKey,
  type QueryScopeId,
  type QuerySubscriberIdentity,
  type QueryVersionId,
} from "./identity";
import { ProducerGenerationClock } from "./producer-generation";

export interface QueryRuntimeOptions {
  readonly producer: QueryProducerPort;
  readonly onFault?: (fault: SanitizedQueryFault) => void;
}

export type OpenQueryBindingResult<Result = unknown> =
  | { readonly ok: true; readonly binding: QueryBinding<Result> }
  | { readonly ok: false; readonly fault: SanitizedQueryFault };

export interface QueryRuntime {
  readonly openBinding: <Result = unknown>(
    identity: QuerySubscriberIdentity,
  ) => OpenQueryBindingResult<Result>;
  readonly offerSnapshot: (offer: QuerySnapshotOffer) => QuerySnapshotOfferResult;
  /**
   * Follow a superseded target with a post-commit read of its exact entry. `head` is the
   * commit's paired stream head: a value or in-flight read paired at or past it satisfies the
   * target without another read.
   */
  readonly refreshSnapshot: (
    target: QuerySnapshotTarget,
    complete: (result: QuerySnapshotOfferResult) => void,
    head?: ChangeCursor,
  ) => () => void;
  /**
   * Park the entries the subscribers of `owners` leave until the result finishes, so a successor
   * subscriber attaches to them. With `readAgain: "unsettled"`, the finish starts a post-commit
   * read of each such entry a subscriber holds whose read is in flight or failed: that read came
   * from authority the successor may not run. A delivered value stays.
   */
  readonly beginSubscriberReplacement: (
    owners: readonly string[],
    options?: SubscriberReplacementOptions,
  ) => () => void;
  readonly retireScope: (scope: QueryScopeId) => void;
  readonly shutdown: () => void;
}

export interface SubscriberReplacementOptions {
  readonly readAgain?: "unsettled";
}

type EncodedMap = Map<string, QueryEntry>;
type VersionMap = Map<QueryVersionId, EncodedMap>;
type SubscriberReplacementFrame = {
  readonly owners: ReadonlySet<string>;
  readonly protectedEntries: Set<QueryEntry>;
};

class QueryRuntimeImpl implements QueryRuntime, BindingRuntimePort, QueryEntryHost {
  readonly producer: QueryProducerPort;

  #onFault: ((fault: SanitizedQueryFault) => void) | undefined;
  #generation = new ProducerGenerationClock();
  #bindings = new Map<string, QueryBindingImpl>();
  #scopes = new Map<QueryScopeId, VersionMap>();
  #retiredScopes = new WeakSet<object>();
  #mutatingBindings = new WeakSet<QueryBindingImpl>();
  #pendingBindingDisposals = new WeakSet<QueryBindingImpl>();
  #parkedEmptyEntries = new Set<QueryEntry>();
  #subscriberReplacementFrames = new Set<SubscriberReplacementFrame>();
  #snapshotTargets = new WeakMap<
    QuerySnapshotTarget,
    { readonly entry: QueryEntry; readonly generation: number }
  >();
  #retirementDepth = 0;
  #shutdown = false;

  constructor(options: QueryRuntimeOptions) {
    this.producer = options.producer;
    this.#onFault = options.onFault;
  }

  openBinding<Result = unknown>(identity: QuerySubscriberIdentity): OpenQueryBindingResult<Result> {
    if (this.#shutdown) {
      const fault = occurrenceFault({ phase: "binding" });
      this.reportFault(fault);
      return { ok: false, fault };
    }

    let key: string;
    try {
      key = subscriberIdentityKey(identity);
    } catch {
      const fault = occurrenceFault({ phase: "binding" });
      this.reportFault(fault);
      return { ok: false, fault };
    }
    const predecessor = this.#bindings.get(key);
    if (predecessor !== undefined) {
      if (this.#replacementFramesFor(identity.owner).length > 0) {
        // Solid may evaluate the successor before the predecessor owner's
        // cleanup callback. The replacement window owns that exact handoff:
        // free the subscriber identity now; the later cleanup is idempotent.
        this.disposeBinding(predecessor);
        if (this.#bindings.has(key)) {
          const fault = occurrenceFault({ phase: "binding" });
          this.reportFault(fault);
          return { ok: false, fault };
        }
      } else {
        const fault = occurrenceFault({ phase: "binding" });
        this.reportFault(fault);
        return { ok: false, fault };
      }
    }
    const binding = new QueryBindingImpl({
      identity,
      subscriberKey: key,
      runtime: this,
    });
    this.#bindings.set(key, binding);
    return {
      ok: true,
      binding: binding as QueryBinding<Result>,
    };
  }

  offerSnapshot(offer: QuerySnapshotOffer): QuerySnapshotOfferResult {
    let normalized: QuerySnapshotOffer | undefined;
    try {
      normalized = normalizeSnapshotOffer(offer);
    } catch {
      // Hostile proxy traps collapse to the fixed fence refusal below.
    }
    if (normalized === undefined) {
      const fault = producerFault({
        phase: "fence",
      });
      this.reportFault(fault);
      return Object.freeze({ status: "refused", fault });
    }
    const captured = this.#snapshotTargets.get(normalized.target);
    if (captured === undefined) {
      const fault = producerFault({ phase: "fence" });
      this.reportFault(fault);
      return Object.freeze({ status: "refused", fault });
    }
    const result = captured.entry.offerSnapshot({
      generation: captured.generation,
      sequence: normalized.sequence,
      value: normalized.value,
      ...(normalized.head === undefined ? {} : { head: normalized.head }),
    });
    if (result.status === "departed" && !this.#shutdown && this.#retirementDepth === 0) {
      // The covered view left, but a live view of the same key (an in-place remount outside a
      // Router navigation) may still show its pre-commit snapshot. The offered value belongs to
      // the departed generation, so it is not installed there; the live entry reads again.
      const live = this.#findEntry(captured.entry.key);
      if (live !== undefined && live !== captured.entry) live.refetch(true);
    }
    return result;
  }

  refreshSnapshot(
    target: QuerySnapshotTarget,
    complete: (result: QuerySnapshotOfferResult) => void,
    head?: ChangeCursor,
  ): () => void {
    const captured = this.#snapshotTargets.get(target);
    if (captured === undefined || this.#shutdown || this.#retirementDepth > 0) {
      const fault = producerFault({ phase: "fence" });
      this.reportFault(fault);
      complete(Object.freeze({ status: "refused", fault }));
      return () => undefined;
    }
    const admitted = head === undefined ? undefined : admitChangeCursor(head);
    return captured.entry.refreshAfterCommit(complete, admitted);
  }

  beginSubscriberReplacement(
    owners: readonly string[],
    options?: SubscriberReplacementOptions,
  ): () => void {
    if (this.#shutdown) return () => undefined;
    const frame: SubscriberReplacementFrame = {
      owners: new Set(owners),
      protectedEntries: new Set(),
    };
    this.#subscriberReplacementFrames.add(frame);
    let finished = false;
    return (): void => {
      if (finished) return;
      finished = true;
      this.#subscriberReplacementFrames.delete(frame);
      for (const entry of frame.protectedEntries) {
        const stillProtected = [...this.#subscriberReplacementFrames].some((candidate) =>
          candidate.protectedEntries.has(entry),
        );
        if (!stillProtected && this.#parkedEmptyEntries.delete(entry)) {
          this.#closeAndEraseEmptyEntry(entry);
        } else if (options?.readAgain !== undefined && !this.#parkedEmptyEntries.has(entry)) {
          entry.readAgainUnsettled();
        }
      }
    };
  }

  captureSnapshotTarget(binding: QueryBindingImpl): QuerySnapshotTarget | undefined {
    return this.captureActiveSnapshot(binding)?.target;
  }

  captureActiveSnapshot(binding: QueryBindingImpl): ActiveQuerySnapshotCapture | undefined {
    if (
      this.#shutdown ||
      binding.isDisposed() ||
      this.#bindings.get(binding.subscriberKey) !== binding
    ) {
      return undefined;
    }
    const entry = binding.currentEntry();
    const generation = entry?.activeGeneration();
    if (entry === undefined || generation === undefined) return undefined;
    const target = Object.freeze(Object.create(null)) as QuerySnapshotTarget;
    this.#snapshotTargets.set(target, Object.freeze({ entry, generation }));
    return Object.freeze({
      target,
      versionId: entry.key.versionId,
      arguments: entry.arguments,
      encodedArguments: entry.key.encodedArguments,
    });
  }

  selectBinding(
    binding: QueryBindingImpl,
    selection: QuerySelection | undefined,
  ): QuerySelectResult {
    if (this.#mutatingBindings.has(binding)) {
      const fault = occurrenceFault({ phase: "binding" });
      this.reportFault(fault);
      return { ok: false, fault };
    }
    this.#mutatingBindings.add(binding);
    try {
      return this.#selectBinding(binding, selection);
    } finally {
      this.#finishBindingMutation(binding);
    }
  }

  #selectBinding(
    binding: QueryBindingImpl,
    selection: QuerySelection | undefined,
  ): QuerySelectResult {
    if (
      this.#shutdown ||
      this.#retirementDepth > 0 ||
      binding.isDisposed() ||
      this.#bindings.get(binding.subscriberKey) !== binding
    ) {
      const fault = occurrenceFault({ phase: "binding" });
      this.reportFault(fault);
      return { ok: false, fault };
    }

    if (selection === undefined) {
      this.#detach(binding);
      return { ok: true };
    }

    const prepared = this.#prepare(selection);
    if (!prepared.ok) {
      this.#detach(binding);
      return { ok: false, failure: prepared.failure };
    }

    const nextKey: QueryEntryKey = Object.freeze({
      versionId: prepared.selection.contract.versionId,
      encodedArguments: prepared.selection.encodedArguments,
      scope: prepared.selection.scope,
    });
    const contractEncoding = this.#contractEncoding(selection);
    if (!contractEncoding.ok) {
      this.#detach(binding);
      return { ok: false, failure: contractEncoding.failure };
    }
    const current = binding.currentEntry();
    if (current !== undefined && sameQueryEntryKey(current.key, nextKey)) {
      if (current.contractEncoding !== contractEncoding.encoded) {
        this.#detach(binding);
        const fault = occurrenceFault({ phase: "entry" });
        this.reportFault(fault);
        return { ok: false, fault };
      }
      return { ok: true };
    }

    // Old authority is gone before retired-scope refusal or new work.
    this.#detach(binding);
    if (this.#retiredScopes.has(prepared.selection.scope) || this.#shutdown) {
      const fault = occurrenceFault({ phase: "scope" });
      this.reportFault(fault);
      return { ok: false, fault };
    }

    let entry = this.#findEntry(nextKey);
    if (entry !== undefined && entry.contractEncoding !== contractEncoding.encoded) {
      const fault = occurrenceFault({ phase: "entry" });
      this.reportFault(fault);
      return { ok: false, fault };
    }
    let created = false;
    if (entry === undefined) {
      entry = new QueryEntry({
        key: nextKey,
        contract: prepared.selection.contract,
        contractEncoding: contractEncoding.encoded,
        arguments: prepared.selection.arguments,
        host: this,
      });
      this.#putEntry(entry);
      created = true;
    }

    const attachment = binding.attachEntry(entry);
    try {
      entry.addSubscriber(binding.subscriberKey, binding, attachment);
      this.#parkedEmptyEntries.delete(entry);
    } catch {
      binding.detachEntry();
      const fault = occurrenceFault({ phase: "entry" });
      this.reportFault(fault);
      if (created) {
        entry.retire();
        this.removeEmptyEntry(entry);
      }
      return { ok: false, fault };
    }
    if (created) entry.start();
    return { ok: true };
  }

  refetchBinding(binding: QueryBindingImpl): boolean {
    if (
      this.#shutdown ||
      this.#retirementDepth > 0 ||
      binding.isDisposed() ||
      this.#mutatingBindings.has(binding)
    ) {
      return false;
    }
    this.#mutatingBindings.add(binding);
    try {
      const entry = binding.currentEntry();
      return entry?.refetch() ?? false;
    } finally {
      this.#finishBindingMutation(binding);
    }
  }

  disposeBinding(binding: QueryBindingImpl): void {
    if (binding.isDisposed()) return;
    if (this.#mutatingBindings.has(binding)) {
      this.#pendingBindingDisposals.add(binding);
      return;
    }
    this.#mutatingBindings.add(binding);
    try {
      this.#disposeBindingNow(binding);
    } finally {
      this.#finishBindingMutation(binding);
    }
  }

  retireScope(scope: QueryScopeId): void {
    if (this.#retiredScopes.has(scope)) return;
    // Mark first: re-entrant attachment is refused before teardown begins.
    this.#retiredScopes.add(scope);
    const versions = this.#scopes.get(scope);
    this.#scopes.delete(scope);
    if (versions === undefined) return;
    this.#retirementDepth += 1;
    try {
      for (const encoded of versions.values()) {
        for (const entry of encoded.values()) {
          this.#parkedEmptyEntries.delete(entry);
          for (const frame of this.#subscriberReplacementFrames) {
            frame.protectedEntries.delete(entry);
          }
          entry.retire();
        }
        encoded.clear();
      }
      versions.clear();
    } finally {
      this.#retirementDepth -= 1;
    }
  }

  shutdown(): void {
    if (this.#shutdown) return;
    this.#shutdown = true;
    for (const scope of [...this.#scopes.keys()]) {
      this.retireScope(scope);
    }
    for (const binding of [...this.#bindings.values()]) {
      binding.markDisposed();
    }
    this.#bindings.clear();
  }

  nextGeneration(): number {
    return this.#generation.next();
  }

  reportFault(fault: SanitizedQueryFault): void {
    try {
      this.#onFault?.(fault);
    } catch {
      // Reporting is observational and never becomes query authority.
    }
  }

  removeEmptyEntry(entry: QueryEntry): void {
    if (
      [...this.#subscriberReplacementFrames].some((frame) => frame.protectedEntries.has(entry)) &&
      this.#retirementDepth === 0 &&
      !this.#shutdown
    ) {
      this.#parkedEmptyEntries.add(entry);
      return;
    }
    this.#closeAndEraseEmptyEntry(entry);
  }

  protectEntryForReplacement(entry: QueryEntry, owner: string): void {
    for (const frame of this.#replacementFramesFor(owner)) {
      frame.protectedEntries.add(entry);
    }
  }

  #closeAndEraseEmptyEntry(entry: QueryEntry): void {
    this.#parkedEmptyEntries.delete(entry);
    for (const frame of this.#subscriberReplacementFrames) {
      frame.protectedEntries.delete(entry);
    }
    if (!entry.closeIfEmpty()) return;
    const versions = this.#scopes.get(entry.key.scope);
    const encoded = versions?.get(entry.key.versionId);
    if (encoded?.get(entry.key.encodedArguments) === entry) {
      encoded.delete(entry.key.encodedArguments);
      if (encoded.size === 0) {
        versions?.delete(entry.key.versionId);
      }
      if (versions?.size === 0) {
        this.#scopes.delete(entry.key.scope);
      }
    }
  }

  #prepare(selection: QuerySelection):
    | {
        readonly ok: true;
        readonly selection: PreparedQuerySelection;
      }
    | { readonly ok: false; readonly failure: ValidationFailure } {
    try {
      const validated = validateTransportTuple(selection.arguments, selection.contract.arguments);
      if (!validated.ok) return validated;
      const encoded = encodeValidatedTuple(
        validated.value as readonly unknown[],
        selection.contract.arguments,
      );
      if (!encoded.ok) return encoded;
      return {
        ok: true,
        selection: Object.freeze({
          contract: selection.contract,
          arguments: validated.value as readonly unknown[],
          encodedArguments: encoded.encoded,
          scope: selection.scope,
        }),
      };
    } catch {
      return {
        ok: false,
        failure: Object.freeze({ reason: "query-selection-invalid" }),
      };
    }
  }

  #contractEncoding(
    selection: QuerySelection,
  ):
    | { readonly ok: true; readonly encoded: string }
    | { readonly ok: false; readonly failure: ValidationFailure } {
    try {
      const encoded = encodeTransportValue({
        arguments: selection.contract.arguments,
        result: selection.contract.result,
      });
      return encoded;
    } catch {
      return {
        ok: false,
        failure: Object.freeze({ reason: "query-contract-invalid" }),
      };
    }
  }

  #detach(binding: QueryBindingImpl): void {
    const old = binding.detachEntry();
    old?.removeSubscriber(
      binding.subscriberKey,
      this.#replacementFramesFor(binding.identity.owner).length > 0
        ? binding.identity.owner
        : undefined,
    );
  }

  #disposeBindingNow(binding: QueryBindingImpl): void {
    if (binding.isDisposed()) return;
    const old = binding.currentEntry();
    // Fence the occurrence before producer disposal can re-enter.
    binding.markDisposed();
    this.#bindings.delete(binding.subscriberKey);
    old?.removeSubscriber(
      binding.subscriberKey,
      this.#replacementFramesFor(binding.identity.owner).length > 0
        ? binding.identity.owner
        : undefined,
    );
  }

  #finishBindingMutation(binding: QueryBindingImpl): void {
    this.#mutatingBindings.delete(binding);
    if (this.#pendingBindingDisposals.delete(binding)) {
      this.disposeBinding(binding);
    }
  }

  #findEntry(key: QueryEntryKey): QueryEntry | undefined {
    return this.#scopes.get(key.scope)?.get(key.versionId)?.get(key.encodedArguments);
  }

  #replacementFramesFor(owner: string): SubscriberReplacementFrame[] {
    return [...this.#subscriberReplacementFrames].filter((frame) => frame.owners.has(owner));
  }

  #putEntry(entry: QueryEntry): void {
    let versions = this.#scopes.get(entry.key.scope);
    if (versions === undefined) {
      versions = new Map();
      this.#scopes.set(entry.key.scope, versions);
    }
    let encoded = versions.get(entry.key.versionId);
    if (encoded === undefined) {
      encoded = new Map();
      versions.set(entry.key.versionId, encoded);
    }
    encoded.set(entry.key.encodedArguments, entry);
  }
}

function normalizeSnapshotOffer(value: unknown): QuerySnapshotOffer | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const keys = Reflect.ownKeys(value);
  const hasHead = keys.includes("head");
  if (
    keys.length !== (hasHead ? 4 : 3) ||
    keys.some(
      (key) => typeof key !== "string" || !["target", "sequence", "value", "head"].includes(key),
    )
  ) {
    return undefined;
  }
  const offer = value as Partial<QuerySnapshotOffer>;
  const target = offer.target;
  const sequence = offer.sequence;
  const snapshotValue = offer.value;
  const head = hasHead ? admitChangeCursor(offer.head) : undefined;
  if (
    target === null ||
    typeof target !== "object" ||
    !Number.isSafeInteger(sequence) ||
    (sequence as number) <= 0 ||
    (hasHead && head === undefined)
  ) {
    return undefined;
  }
  return Object.freeze({
    target: target as QuerySnapshotTarget,
    sequence: sequence as number,
    value: snapshotValue,
    ...(head === undefined ? {} : { head }),
  });
}

export function createQueryRuntime(options: QueryRuntimeOptions): QueryRuntime {
  return new QueryRuntimeImpl(options);
}
