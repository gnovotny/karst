/**
 * Records the options production code hands to pinned Tailwind `compile()`, for the no-JS proofs.
 * Test files install it with `vi.mock("tailwindcss", ...)`; it imports nothing that loads Tailwind.
 */
export interface TailwindCompileObservation {
  /** Option names passed to `compile()`; production passes no `loadModule`. */
  readonly optionKeys: readonly string[];
  /** Every stylesheet id Tailwind asked the production loader for. */
  readonly stylesheets: string[];
}

export const TAILWIND_COMPILES: TailwindCompileObservation[] = [];

type LoadStylesheet = (
  id: string,
  base: string,
) => Promise<{ path: string; base: string; content: string }>;

export function observeTailwindCompile<T extends { readonly compile: unknown }>(actual: T): T {
  const original = actual.compile as (css: string, options: object) => unknown;
  const compile = (css: string, options: { readonly loadStylesheet?: LoadStylesheet } = {}) => {
    const seen: TailwindCompileObservation = {
      optionKeys: Object.keys(options).sort(),
      stylesheets: [],
    };
    TAILWIND_COMPILES.push(seen);
    const loadStylesheet = options.loadStylesheet;
    return original(
      css,
      loadStylesheet === undefined
        ? options
        : {
            ...options,
            loadStylesheet: (id: string, base: string) => {
              seen.stylesheets.push(id);
              return loadStylesheet(id, base);
            },
          },
    );
  };
  return { ...actual, compile };
}
