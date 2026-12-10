import { createContext, getOwner, useContext } from "solid-js";
import type { ManagedOptimisticViewSinkV1 } from "./managed-optimism.js";

export type QueryReference = ((...args: any[]) => unknown) & {
  readonly key: string;
  readonly keyFor: (...args: any[]) => string;
};

export interface RefreshDriverV1 {
  readonly subscribe: (
    query: QueryReference,
    args: readonly unknown[],
    onRefresh: () => void,
  ) => (() => void) | null;
  readonly invoke?: (
    query: QueryReference,
    args: readonly unknown[],
    run: () => unknown,
  ) => unknown;
}

export interface OptimismDriverV1 {
  readonly bindView: (
    query: QueryReference,
    args: () => readonly unknown[],
    options: { readonly key?: string },
    sink: ManagedOptimisticViewSinkV1,
  ) => () => void;
}

export interface ReactiveDataProviderV1 {
  readonly revision: 1;
  readonly refresh?: RefreshDriverV1;
  readonly optimism?: OptimismDriverV1;
}

const PROVIDER = Symbol.for("karst.reactive-data.provider.v1");
export const ReactiveDataContext = createContext<ReactiveDataProviderV1 | null>(null);

export function selectedProvider(): ReactiveDataProviderV1 | null {
  const owner = getOwner();
  const local = owner === null ? null : useContext(ReactiveDataContext);
  if (local !== null) return local;
  const candidate = (globalThis as Record<PropertyKey, unknown>)[PROVIDER];
  return candidate !== null &&
    typeof candidate === "object" &&
    (candidate as { revision?: unknown }).revision === 1
    ? (candidate as ReactiveDataProviderV1)
    : null;
}
