/**
 * The Workers runtime module (`cloudflare:workers`), imported dynamically: Node, which loads the
 * built Worker to render a client-mode shell, has no such module. The D1 entry imports it at its
 * first data call; the Durable Object entry at module load (a top-level await), falling back under
 * Node with {@link isNodeWithoutWorkersRuntime}.
 */
export async function workersRuntime(): Promise<WorkersRuntime> {
  // Keeps the module, not the promise, which a request must not await from another's context.
  // @ts-expect-error -- the Workers runtime's module; it has no types under Node.
  return (loaded ??= (await import("cloudflare:workers")) as WorkersRuntime);
}

interface WorkersRuntime {
  readonly env: Readonly<Record<string, unknown>>;
  readonly DurableObject: abstract new (ctx: never, env: unknown) => object;
}

/** The module once a call has loaded it; each data call reads it again otherwise. */
let loaded: WorkersRuntime | undefined;

/** The Worker's binding named `name` in `wrangler.jsonc`, read from the runtime's `env`. */
export async function workersBinding<T>(name: string): Promise<T> {
  const binding = (await workersRuntime()).env[name];
  if (binding === undefined)
    throw new Error(
      `the Worker has no binding named ${name}; wrangler.jsonc declares its bindings`,
    );
  return binding as T;
}

/** Node's refusal of the `cloudflare:` scheme, which means the module is loading outside Workers. */
export function isNodeWithoutWorkersRuntime(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "ERR_UNSUPPORTED_ESM_URL_SCHEME";
}
