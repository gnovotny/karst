/**
 * Golden configuration cases for.
 *
 * This module deliberately owns its fixture types. The production perimeter
 * does not exist yet; later tasks adapt their implementation to this table.
 */

export type AnonymousConfigDecision = "D1" | "D2" | "D5";

export type CorsFixture =
  | { readonly kind: "none" }
  | { readonly kind: "allow"; readonly origins: readonly string[] }
  | { readonly kind: "reflect-request-origin" };

export interface AnonymousConfigInput {
  readonly localAppId: string;
  readonly bindAddress: string;
  readonly advertisedBaseUrl: string;
  readonly origin: string;
  readonly cors: CorsFixture;
  readonly zeroVehicle: "none" | "declared";
}

export type AnonymousConfigExpected =
  | { readonly kind: "accept" }
  | {
      readonly kind: "refuse";
      readonly code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK";
      readonly field:
        | "localAppId"
        | "bindAddress"
        | "advertisedBaseUrl"
        | "advertisedBaseUrlHost"
        | "origin"
        | "cors"
        | "zeroVehicle";
    };

export interface AnonymousConfigFixture {
  readonly id: string;
  readonly input: AnonymousConfigInput;
  readonly expected: AnonymousConfigExpected;
  readonly why: AnonymousConfigDecision;
  /** Deferred hostile-spelling debt under dev admission. */
  readonly tail?: true;
}

const LOOPBACK: AnonymousConfigInput = {
  localAppId: "local-app:fixture",
  bindAddress: "127.0.0.1",
  advertisedBaseUrl: "http://127.0.0.1:8393",
  origin: "http://127.0.0.1:8393",
  cors: { kind: "none" },
  zeroVehicle: "none",
};

export const ANONYMOUS_CONFIG_TABLE = [
  {
    id: "exact-ipv4-loopback",
    input: LOOPBACK,
    expected: { kind: "accept" },
    why: "D1",
  },
  {
    id: "empty-local-app-id",
    input: { ...LOOPBACK, localAppId: "" },
    expected: { kind: "refuse", code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK", field: "localAppId" },
    why: "D1",
  },
  {
    id: "malformed-local-app-id",
    input: { ...LOOPBACK, localAppId: "fixture" },
    expected: { kind: "refuse", code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK", field: "localAppId" },
    why: "D1",
  },
  {
    id: "unspecified-ipv4-bind",
    input: { ...LOOPBACK, bindAddress: "0.0.0.0" },
    expected: { kind: "refuse", code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK", field: "bindAddress" },
    why: "D1",
  },
  {
    id: "unspecified-ipv6-bind",
    input: { ...LOOPBACK, bindAddress: "::" },
    expected: { kind: "refuse", code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK", field: "bindAddress" },
    why: "D1",
  },
  {
    id: "lan-bind",
    input: { ...LOOPBACK, bindAddress: "192.168.1.23" },
    expected: { kind: "refuse", code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK", field: "bindAddress" },
    why: "D1",
  },
  {
    id: "public-bind",
    input: { ...LOOPBACK, bindAddress: "203.0.113.10" },
    expected: { kind: "refuse", code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK", field: "bindAddress" },
    why: "D1",
  },
  {
    id: "localhost-by-name",
    input: { ...LOOPBACK, bindAddress: "localhost" },
    expected: { kind: "refuse", code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK", field: "bindAddress" },
    why: "D1",
  },
  {
    id: "credential-bearing-advertised-url",
    input: {
      ...LOOPBACK,
      advertisedBaseUrl:
        "http://SuperSecret42!:SuperSecret42!@127.0.0.1:8393/SuperSecret42!?token=SuperSecret42!",
    },
    expected: {
      kind: "refuse",
      code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK",
      field: "advertisedBaseUrl",
    },
    why: "D1",
  },
  {
    id: "path-bearing-advertised-url",
    input: {
      ...LOOPBACK,
      advertisedBaseUrl: "http://127.0.0.1:8393/secret-token-in-path",
    },
    expected: {
      kind: "refuse",
      code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK",
      field: "advertisedBaseUrl",
    },
    why: "D1",
  },
  {
    id: "normalized-ipv4-bind-coordinate",
    input: { ...LOOPBACK, bindAddress: "127.000.000.001" },
    expected: { kind: "accept" },
    why: "D1",
  },
  {
    id: "different-loopback-ipv4-coordinate",
    input: {
      ...LOOPBACK,
      advertisedBaseUrl: "http://127.0.0.2:8393",
      origin: "http://127.0.0.2:8393",
    },
    expected: {
      kind: "refuse",
      code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK",
      field: "advertisedBaseUrlHost",
    },
    why: "D1",
  },
  {
    id: "different-loopback-address-family",
    input: {
      ...LOOPBACK,
      bindAddress: "::1",
    },
    expected: {
      kind: "refuse",
      code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK",
      field: "advertisedBaseUrlHost",
    },
    why: "D1",
  },
  {
    id: "foreign-origin",
    input: { ...LOOPBACK, origin: "http://127.0.0.1:8394" },
    expected: { kind: "refuse", code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK", field: "origin" },
    why: "D1",
  },
  {
    id: "wildcard-cors",
    input: { ...LOOPBACK, cors: { kind: "allow", origins: ["*"] } },
    expected: { kind: "refuse", code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK", field: "cors" },
    why: "D1",
  },
  {
    id: "reflected-origin-cors",
    input: { ...LOOPBACK, cors: { kind: "reflect-request-origin" } },
    expected: { kind: "refuse", code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK", field: "cors" },
    why: "D1",
  },
  {
    id: "declared-zero-vehicle",
    input: { ...LOOPBACK, zeroVehicle: "declared" },
    expected: { kind: "refuse", code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK", field: "zeroVehicle" },
    // The refusal is the boot gate's fail-closed machinery for a vehicle whose route
    // gate does not exist yet; it does not itself classify a request route.
    why: "D1",
  },
  {
    id: "unicode-host-form",
    input: {
      ...LOOPBACK,
      advertisedBaseUrl: "http://１２７.０.０.１:8393",
    },
    expected: {
      kind: "refuse",
      code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK",
      field: "advertisedBaseUrl",
    },
    why: "D5",
    tail: true,
  },
  {
    id: "ipv6-mapped-ipv4-bind",
    input: { ...LOOPBACK, bindAddress: "::ffff:127.0.0.1" },
    expected: { kind: "refuse", code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK", field: "bindAddress" },
    why: "D5",
    tail: true,
  },
  {
    id: "trailing-dot-origin",
    input: { ...LOOPBACK, origin: "http://localhost.:8393" },
    expected: { kind: "refuse", code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK", field: "origin" },
    why: "D5",
    tail: true,
  },
] as const satisfies readonly AnonymousConfigFixture[];
