import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js";

import {
  canonicalBlobValue,
  clientMetadataProtocolError,
  createHttpStorageRuntime,
  storageUrl,
  type BlobMetadata,
  type BlobValue,
} from "./storage-runtime.js";

/** A whole blob value read through the storage membrane's metadata request. */
export type StoredBlob =
  | { readonly status: "empty" }
  | { readonly status: "pending" }
  | { readonly status: "ready"; readonly blob: BlobValue; readonly metadata: BlobMetadata }
  | { readonly status: "failed"; readonly code: string };

/**
 * Resolve a blob value with one storage metadata read per value. A newer value aborts the older
 * read, so a superseded response never shows. Malformed values fail with KST_STORAGE_METADATA_PROTOCOL_FAILED without a request.
 */
export function createStoredBlob(value: Accessor<unknown>): Accessor<StoredBlob> {
  const runtime = createHttpStorageRuntime({ fetch: (url, init) => fetch(url, init) });
  const [state, setState] = createSignal<StoredBlob>({ status: "empty" });
  let pending: AbortController | undefined;
  onCleanup(() => pending?.abort());
  createEffect(value, (next) => {
    pending?.abort();
    if (next == null) {
      setState({ status: "empty" });
      return;
    }
    let blob: BlobValue;
    try {
      blob = canonicalBlobValue(next);
    } catch (error) {
      setState({ status: "failed", code: clientMetadataProtocolError(error).code });
      return;
    }
    setState({ status: "pending" });
    const controller = new AbortController();
    pending = controller;
    void runtime.metadata({ blob, signal: controller.signal }).then(
      (metadata) => {
        if (!controller.signal.aborted) setState({ status: "ready", blob, metadata });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const code =
          typeof error === "object" && error !== null && "code" in error
            ? String(error.code)
            : "KST_STORAGE_METADATA_PROTOCOL_FAILED";
        setState({ status: "failed", code });
      },
    );
  });
  return state;
}

/**
 * An image source's URL: a blob value's storage URL once its read answers, or the URL as given.
 * `settle` records how the URL loaded, so a new URL is loading again until it settles. Image and
 * ImageGallery share it.
 */
export function createImageSource(src: Accessor<BlobValue | string>) {
  const blob = createStoredBlob(() => (typeof src() === "string" ? null : src()));
  const [settled, setSettled] = createSignal<{ readonly url: string; readonly ok: boolean }>();
  const url = () => {
    const source = src();
    if (typeof source === "string") return source;
    const state = blob();
    return state.status === "ready" ? storageUrl(state.blob) : undefined;
  };
  const outcome = () => {
    const last = settled();
    return last !== undefined && last.url === url() ? last.ok : undefined;
  };
  const code = () => {
    const state = blob();
    return state.status === "failed" ? state.code : undefined;
  };
  return {
    url,
    code,
    loaded: () => outcome() === true,
    failed: () => outcome() === false || code() !== undefined,
    // Kobalte's Image reports an empty src as an error; only a URL settles.
    settle: (ok: boolean) => {
      const current = url();
      if (current) setSettled({ url: current, ok });
    },
  };
}
