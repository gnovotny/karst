// Type sidecar for the JS esbuild driver. `build.mjs` is plain JS (run by
// Node as the `bundle` script, excluded from tsc `include`), but the smoke test
// dynamic-imports it, so under `strict` the import edge needs a declaration.
import type { Metafile } from "esbuild";

export function buildBundle(): Promise<{ readonly metafile: Metafile }>;
