import { lazy } from "solid-js";

/** The compiler resolves this loader's exact import edge into the browser asset manifest. */
export interface LazyModule<M> {
  readonly moduleUrl: string;
  readonly load: () => Promise<M>;
}

/** Keep the public component type independent of its private implementation module. */
export function lazyExport<M, K extends keyof M & string>(module: LazyModule<M>, name: K): M[K] {
  return lazy(
    module.load as () => Promise<Record<K, never>>,
    { export: name },
    module.moduleUrl,
  ) as M[K];
}
