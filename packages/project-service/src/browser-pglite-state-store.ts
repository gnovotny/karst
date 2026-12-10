import { holdEventLoopWhilePending } from "@karst/os";

import {
  decodeAtomicEnvelope,
  encodeAtomicEnvelope,
  type AtomicEnvelopeCodec,
} from "./atomic-store.js";
import {
  errorDetail,
  isProjectDiagnosticError,
  type ProjectDiagnosticError,
} from "@karst/authoring-surface/project-diagnostic";
import { browserStorageQuotaExceeded, projectRuntimeFailed } from "./diagnostics.js";

interface BrowserRequest {
  readonly result: unknown;
  readonly error: Error | null;
  onsuccess: (() => void) | null;
  onerror: (() => void) | null;
}

interface BrowserObjectStore {
  get(key: string): BrowserRequest;
  add(value: Uint8Array, key: string): BrowserRequest;
  put(value: Uint8Array, key: string): BrowserRequest;
}

interface BrowserDatabase {
  readonly objectStoreNames: { contains(name: string): boolean };
  createObjectStore(name: string): void;
  transaction(
    name: string,
    mode: "readonly" | "readwrite",
  ): {
    readonly error: Error | null;
    oncomplete: (() => void) | null;
    onabort: (() => void) | null;
    abort(): void;
    objectStore(name: string): BrowserObjectStore;
  };
  close(): void;
}

interface BrowserOpenRequest extends BrowserRequest {
  onupgradeneeded: (() => void) | null;
}

interface BrowserIndexedDBFactory {
  open(name: string, version: number): BrowserOpenRequest;
}

/** Which store's IndexedDB registry a record lives in, and the component that reports its failures. */
export interface BrowserStoreRegistry {
  readonly name: string;
  readonly component: "browser-pglite-registry" | "browser-sqlite-registry";
}

const PGLITE_REGISTRY: BrowserStoreRegistry = Object.freeze({
  name: "karst_browser_pglite_registry_v1",
  component: "browser-pglite-registry",
});
const RECORDS = "records";

function factory(): BrowserIndexedDBFactory {
  const browser = (
    globalThis as unknown as { readonly self?: { readonly indexedDB?: BrowserIndexedDBFactory } }
  ).self;
  if (typeof browser?.indexedDB?.open !== "function") {
    throw new TypeError("browser IndexedDB registry is unavailable");
  }
  return browser.indexedDB;
}

function openRegistry(name: string): Promise<BrowserDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory().open(name, 1);
    request.onupgradeneeded = () => {
      const db = request.result as BrowserDatabase;
      if (!db.objectStoreNames.contains(RECORDS)) db.createObjectStore(RECORDS);
    };
    request.onsuccess = () => resolve(request.result as BrowserDatabase);
    request.onerror = () =>
      reject(request.error ?? new Error(`browser registry ${name} opening failed`));
  });
}

const isQuota = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { readonly name?: unknown }).name === "QuotaExceededError";

/**
 * The failure a transaction reports. A quota refusal may surface on the request or only on the
 * aborted transaction (whose pending requests then report AbortError), so it wins over either.
 */
function transactionFailure(...candidates: readonly (Error | null | undefined)[]): Error {
  return (
    candidates.find(isQuota) ??
    candidates.find((candidate) => candidate != null) ??
    new Error("browser registry transaction aborted")
  );
}

/**
 * A registry operation that did not complete: KST_BROWSER_STORAGE_QUOTA_EXCEEDED for quota (opening the database can need
 * storage too), otherwise KST_RUNTIME_OPERATION_FAILED. Never raw.
 */
function registryFailure(
  component: BrowserStoreRegistry["component"],
  operation: "read" | "write",
  error: unknown,
): ProjectDiagnosticError {
  if (isProjectDiagnosticError(error)) return error;
  if (isQuota(error)) return browserStorageQuotaExceeded(component, error);
  const name =
    typeof error === "object" &&
    error !== null &&
    typeof (error as { name?: unknown }).name === "string"
      ? `${(error as { name: string }).name}: `
      : "";
  return projectRuntimeFailed(
    component,
    `registry ${operation} failed: ${name}${errorDetail(error)}`,
  );
}

/** Origin-persistent selection record. The service process's mutation lease serializes its changes; the
 * Worker lock independently excludes another live writer for the selected store. */
export class BrowserPGliteStateStore<T> {
  readonly path: string;

  constructor(
    projectRoot: string,
    readonly codec: AtomicEnvelopeCodec<T>,
    readonly registry: BrowserStoreRegistry = PGLITE_REGISTRY,
  ) {
    this.path = `project:${projectRoot}`;
  }

  /** IndexedDB work holds the event loop while pending (`holdEventLoopWhilePending`). */
  #operation<R>(
    mode: "readonly" | "readwrite",
    begin: (store: BrowserObjectStore) => BrowserRequest,
    result: (request: BrowserRequest) => R,
  ): Promise<R> {
    return holdEventLoopWhilePending(this.#transact(mode, begin, result));
  }

  async #transact<R>(
    mode: "readonly" | "readwrite",
    begin: (store: BrowserObjectStore) => BrowserRequest,
    result: (request: BrowserRequest) => R,
  ): Promise<R> {
    const db = await openRegistry(this.registry.name);
    try {
      return await new Promise<R>((resolve, reject) => {
        let transaction;
        let request: BrowserRequest;
        try {
          transaction = db.transaction(RECORDS, mode);
          request = begin(transaction.objectStore(RECORDS));
        } catch (error) {
          reject(error);
          return;
        }
        let requestError: Error | null = null;
        request.onerror = () => {
          requestError = request.error;
        };
        transaction.oncomplete = () => {
          try {
            resolve(result(request));
          } catch (error) {
            reject(error);
          }
        };
        transaction.onabort = () => reject(transactionFailure(requestError, transaction.error));
      });
    } finally {
      db.close();
    }
  }

  async read(): Promise<T | null> {
    try {
      const value = await this.#operation(
        "readonly",
        (store) => store.get(this.path),
        (request) => request.result,
      );
      if (value === undefined) return null;
      if (!(value instanceof Uint8Array))
        throw new TypeError("browser registry record is malformed");
      return decodeAtomicEnvelope(value, this.codec);
    } catch (error) {
      throw registryFailure(this.registry.component, "read", error);
    }
  }

  async createNew(
    payload: T,
  ): Promise<{ readonly kind: "created"; readonly bytes: number } | { readonly kind: "exists" }> {
    const bytes = encodeAtomicEnvelope(payload, this.codec);
    try {
      await this.#operation(
        "readwrite",
        (store) => store.add(bytes, this.path),
        () => undefined,
      );
      return Object.freeze({ kind: "created", bytes: bytes.byteLength });
    } catch (error) {
      if (error instanceof Error && error.name === "ConstraintError")
        return Object.freeze({ kind: "exists" });
      throw registryFailure(this.registry.component, "write", error);
    }
  }

  #compareAndWrite(previous: T, bytes: Uint8Array): Promise<void> {
    return holdEventLoopWhilePending(this.#transactCompareAndWrite(previous, bytes));
  }

  async #transactCompareAndWrite(previous: T, bytes: Uint8Array): Promise<void> {
    const expected = encodeAtomicEnvelope(previous, this.codec);
    const db = await openRegistry(this.registry.name);
    try {
      await new Promise<void>((resolve, reject) => {
        let transaction;
        let request: BrowserRequest;
        try {
          transaction = db.transaction(RECORDS, "readwrite");
          request = transaction.objectStore(RECORDS).get(this.path);
        } catch (error) {
          reject(error);
          return;
        }
        let refusal: Error | undefined;
        let writeError: Error | null = null;
        request.onsuccess = () => {
          const observed = request.result;
          if (
            !(observed instanceof Uint8Array) ||
            observed.byteLength !== expected.byteLength ||
            !observed.every((byte, index) => byte === expected[index])
          ) {
            refusal = new TypeError("browser registry changed during ownership transition");
            transaction.abort();
            return;
          }
          try {
            const write = transaction.objectStore(RECORDS).put(bytes, this.path);
            write.onerror = () => {
              writeError = write.error;
            };
          } catch (error) {
            refusal = error instanceof Error ? error : new Error(String(error));
            transaction.abort();
          }
        };
        transaction.oncomplete = () => resolve();
        transaction.onabort = () =>
          reject(transactionFailure(refusal, writeError, transaction.error));
      });
    } finally {
      db.close();
    }
  }

  async replace(
    previous: T,
    payload: T,
  ): Promise<{ readonly kind: "replaced"; readonly bytes: number }> {
    const bytes = encodeAtomicEnvelope(payload, this.codec);
    try {
      await this.#compareAndWrite(previous, bytes);
    } catch (error) {
      throw registryFailure(this.registry.component, "write", error);
    }
    return Object.freeze({ kind: "replaced", bytes: bytes.byteLength });
  }
}
