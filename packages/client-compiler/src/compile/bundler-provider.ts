// The selected bundler, apart from the Node-only library assembly so browser builds can name it.

export interface BundlerProvider {
  readonly build: (typeof import("esbuild"))["build"];
}

/** Retain the selected build function across a multi-build operation. */
export function captureBundlerProvider(provider: BundlerProvider): BundlerProvider {
  return Object.freeze({ build: provider.build });
}
