import type { NativeServerIdentitiesV1 } from "@karst/atlas";

/** A server identity table for runtime tests: every family empty unless given. */
export function serverIdentities(
  table: Partial<Omit<NativeServerIdentitiesV1, "revision">> = {},
): NativeServerIdentitiesV1 {
  return Object.freeze({
    revision: 2 as const,
    callables: table.callables ?? [],
    actions: table.actions ?? [],
    queries: table.queries ?? [],
    routes: table.routes ?? [],
    optimisticMappings: table.optimisticMappings ?? [],
  });
}

/** A table mapping each callable key to its reference id. */
export function callableIdentities(
  callables: Readonly<Record<string, string>>,
  table: Partial<Omit<NativeServerIdentitiesV1, "revision" | "callables">> = {},
): NativeServerIdentitiesV1 {
  return serverIdentities({
    ...table,
    callables: Object.entries(callables).map(([callableKey, serverReferenceId]) => ({
      callableKey,
      serverReferenceId,
    })),
  });
}

/** A table serving one managed action and its callable under `serverReferenceId`. */
export function managedActionIdentities(
  binding: Readonly<{ actionProjectionId: string; declarationSiteId: string; callableKey: string }>,
  serverReferenceId: string,
): NativeServerIdentitiesV1 {
  return callableIdentities(
    { [binding.callableKey]: serverReferenceId },
    {
      actions: [
        {
          actionProjectionId: binding.actionProjectionId,
          declarationSiteId: binding.declarationSiteId,
          serverReferenceId,
        },
      ],
    },
  );
}
