/**
 * A fake adapter's commit point: the invocation keys its saves committed under, as accepted
 * history's annotations or a program's head pointer record them.
 */
import type { SourceInvocationKeyV1 } from "@karst/authoring/project-history-metadata";
import type { SourceTargetBasisV1 } from "@karst/authoring-surface/source-target-contract";
import type {
  SourceTargetAdapterV1,
  SourceTargetInvocationLookupV1,
} from "../../src/source-target-authoring.js";

export function invocationLogV1(): {
  /** Records a save's key, as its commit does; call it once the save committed. */
  record(
    options: { readonly invocation?: SourceInvocationKeyV1 } | undefined,
    basis: SourceTargetBasisV1,
  ): void;
  readonly lookups: Pick<SourceTargetAdapterV1, "lookupInvocation" | "savesSince">;
} {
  const committed = new Map<string, Extract<SourceTargetInvocationLookupV1, { kind: "saved" }>>();
  return {
    record(options, basis) {
      const key = options?.invocation;
      if (key !== undefined) committed.set(key.invocationId, { kind: "saved", basis, key });
    },
    lookups: {
      lookupInvocation: async (id) => committed.get(id) ?? { kind: "absent" },
      savesSince: async () => null,
    },
  };
}
