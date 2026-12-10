/**
 * Synthetic secret-exclusion canaries for.
 *
 * None of these values is a live credential. Their intentionally conspicuous
 * spelling makes accidental use as real authority implausible.
 */

export type CanaryDecision = "D6";
export type CanarySurface =
  | "asset-body"
  | "header"
  | "diagnostic-payload"
  | "repair-param";

export type CanaryPayload =
  | { readonly kind: "bytes"; readonly value: string }
  | {
      readonly kind: "headers";
      readonly value: Readonly<Record<string, string>>;
    };

export interface AnonymousCanaryFixture {
  readonly id: string;
  readonly canaryKind:
    | "bearer"
    | "database-url-variable"
    | "postgres-credential-url"
    | "provider-key"
    | "clean-control";
  readonly surface: CanarySurface;
  readonly payload: CanaryPayload;
  readonly syntheticNotice: "Synthetic canary only; not a real credential.";
  readonly expected:
    | {
        readonly kind: "refuse";
        readonly code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN";
        readonly phase: "secret-exclusion";
        readonly field: CanarySurface;
      }
    | {
        readonly kind: "admit";
      };
  readonly why: CanaryDecision;
}

export const ANONYMOUS_CANARY_CORPUS = [
  {
    id: "clean-asset-control",
    canaryKind: "clean-control",
    surface: "asset-body",
    payload: {
      kind: "bytes",
      value: "<main>Karst local app</main>",
    },
    syntheticNotice: "Synthetic canary only; not a real credential.",
    expected: {
      kind: "admit",
    },
    why: "D6",
  },
  {
    id: "bearer-in-asset-body",
    canaryKind: "bearer",
    surface: "asset-body",
    payload: {
      kind: "bytes",
      // Synthetic canary only; this is not a real bearer.
      value: "<script>karst-canary-bearer-DO-NOT-USE</script>",
    },
    syntheticNotice: "Synthetic canary only; not a real credential.",
    expected: {
      kind: "refuse",
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      phase: "secret-exclusion",
      field: "asset-body",
    },
    why: "D6",
  },
  {
    id: "database-url-in-header",
    canaryKind: "database-url-variable",
    surface: "header",
    payload: {
      kind: "headers",
      value: {
        // Synthetic canary only; this is not a real database credential.
        "x-debug-database-url":
          "DATABASE_URL=postgres://canary-user:canary-not-a-real-password@127.0.0.1:5432/canary",
      },
    },
    syntheticNotice: "Synthetic canary only; not a real credential.",
    expected: {
      kind: "refuse",
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      phase: "secret-exclusion",
      field: "header",
    },
    why: "D6",
  },
  {
    id: "postgres-url-in-diagnostic",
    canaryKind: "postgres-credential-url",
    surface: "diagnostic-payload",
    payload: {
      kind: "bytes",
      // Synthetic canary only; this is not a real PostgreSQL credential.
      value:
        '{"message":"postgres://canary-user:canary-not-a-real-password@127.0.0.1:5432/canary"}',
    },
    syntheticNotice: "Synthetic canary only; not a real credential.",
    expected: {
      kind: "refuse",
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      phase: "secret-exclusion",
      field: "diagnostic-payload",
    },
    why: "D6",
  },
  {
    id: "provider-key-in-repair-param",
    canaryKind: "provider-key",
    surface: "repair-param",
    payload: {
      kind: "bytes",
      // Synthetic canary only; this is not a real provider key.
      value: '{"repair":{"params":{"key":"sk-canary-provider-key-DO-NOT-USE"}}}',
    },
    syntheticNotice: "Synthetic canary only; not a real credential.",
    expected: {
      kind: "refuse",
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      phase: "secret-exclusion",
      field: "repair-param",
    },
    why: "D6",
  },
] as const satisfies readonly AnonymousCanaryFixture[];
