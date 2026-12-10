import type {
  QueryProducerEvent,
  QueryProducerPort,
  QueryProducerRequest,
  QueryProducerSink,
  QueryProducerSubscription,
} from "../contracts";
import type { QueryScopeId } from "../identity";

export interface ControlledProducerRecord {
  readonly request: QueryProducerRequest;
  readonly sink: QueryProducerSink;
  readonly disposed: boolean;
  readonly disposeCount: number;
}

interface MutableProducerRecord {
  readonly request: QueryProducerRequest;
  readonly sink: QueryProducerSink;
  disposed: boolean;
  disposeCount: number;
}

export class ControlledQueryProducer implements QueryProducerPort {
  #records: MutableProducerRecord[] = [];
  #throwOnOpen = false;
  #throwOnDispose = false;
  #onDispose: (() => void) | undefined;

  readonly open = (
    request: QueryProducerRequest,
    sink: QueryProducerSink,
  ): QueryProducerSubscription => {
    if (this.#throwOnOpen) throw new Error("test producer open failure");
    const record: MutableProducerRecord = {
      request,
      sink,
      disposed: false,
      disposeCount: 0,
    };
    this.#records.push(record);
    return Object.freeze({
      dispose: () => {
        record.disposeCount += 1;
        record.disposed = true;
        this.#onDispose?.();
        if (this.#throwOnDispose) {
          throw new Error("test producer dispose failure");
        }
      },
    });
  };

  records(): readonly ControlledProducerRecord[] {
    return this.#records.map((record) =>
      Object.freeze({
        request: record.request,
        sink: record.sink,
        disposed: record.disposed,
        disposeCount: record.disposeCount,
      }),
    );
  }

  record(generation: number): ControlledProducerRecord | undefined {
    return this.records().find((record) => record.request.generation === generation);
  }

  publish(generation: number, event: QueryProducerEvent): boolean {
    const record = this.#records.find((candidate) => candidate.request.generation === generation);
    if (record === undefined) return false;
    record.sink.publish(event);
    return true;
  }

  throwOnOpen(value = true): void {
    this.#throwOnOpen = value;
  }

  throwOnDispose(value = true): void {
    this.#throwOnDispose = value;
  }

  onDispose(callback: (() => void) | undefined): void {
    this.#onDispose = callback;
  }
}

export interface FakeQueryHost {
  readonly producer: ControlledQueryProducer;
  readonly mintScope: (label?: string) => QueryScopeId;
}

/**
 * This fake is the only test scope minter. Labels are deliberately not
 * stored on the token: scope remains opaque even in test projections.
 */
export function createFakeQueryHost(): FakeQueryHost {
  const producer = new ControlledQueryProducer();
  return Object.freeze({
    producer,
    mintScope: (_label?: string): QueryScopeId =>
      Object.freeze(Object.create(null) as object) as QueryScopeId,
  });
}
