/**
 * Golden request-time origin/forwarding cases. Forwarded and X-Forwarded-*
 * are refused by presence. Every refusal has one record-only KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN cause;
 * every public response is the same uniform refusal envelope. Deferred forms: `tail: true`.
 */

export type OriginDecision = "D1" | "D5";
export type OriginCarrier =
  | "Origin"
  | "Host"
  | "Forwarded"
  | "X-Forwarded-Host"
  | "X-Forwarded-For"
  | "X-Forwarded-Proto";
export type RawHeaderValue = string | readonly string[];
export type RawHeaderBag = Readonly<Record<string, RawHeaderValue>>;

export interface AnonymousOriginRequest {
  readonly method: "GET";
  readonly path: "/" | "/assets/app.js";
  readonly headers: RawHeaderBag;
}

export interface AnonymousOriginProfileFixture {
  readonly advertisedBaseUrl: "http://127.0.0.1:8393";
  readonly advertisedOrigin: "http://127.0.0.1:8393";
}

export interface AnonymousRefusalWireEnvelope {
  readonly status: 403;
  readonly body: '{"ok":false,"code":"KST_ANONYMOUS_REQUEST_REFUSED","fault":"user","message":"not authorized"}';
}

export interface AnonymousOriginRefusalExpected {
  readonly kind: "refuse";
  readonly recordOnlyCause: {
    readonly code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN";
    readonly phase: "origin-enforcement";
    readonly carrier: OriginCarrier;
  };
  readonly wire: AnonymousRefusalWireEnvelope;
}

export type AnonymousOriginExpected =
  | {
      readonly kind: "admit";
      readonly surface: "asset";
    }
  | AnonymousOriginRefusalExpected;

export interface AnonymousOriginFixture {
  readonly id: string;
  readonly profile: AnonymousOriginProfileFixture;
  readonly request: AnonymousOriginRequest;
  readonly expected: AnonymousOriginExpected;
  readonly why: OriginDecision;
  /** Deferred hostile-spelling debt under dev admission. */
  readonly tail?: true;
}

export const ANONYMOUS_ORIGIN_PROFILE: AnonymousOriginProfileFixture = {
  advertisedBaseUrl: "http://127.0.0.1:8393",
  advertisedOrigin: "http://127.0.0.1:8393",
};

export const ANONYMOUS_ORIGIN_UNIFORM_WIRE_ENVELOPE: AnonymousRefusalWireEnvelope =
  {
    status: 403,
    body: '{"ok":false,"code":"KST_ANONYMOUS_REQUEST_REFUSED","fault":"user","message":"not authorized"}',
  };

const EXACT_HOST = "127.0.0.1:8393";
const EXACT_ORIGIN = ANONYMOUS_ORIGIN_PROFILE.advertisedOrigin;

function request(
  headers: RawHeaderBag,
  path: AnonymousOriginRequest["path"] = "/",
): AnonymousOriginRequest {
  return { method: "GET", path, headers };
}

function refusal(carrier: OriginCarrier): AnonymousOriginRefusalExpected {
  return {
    kind: "refuse",
    recordOnlyCause: {
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      phase: "origin-enforcement",
      carrier,
    },
    wire: ANONYMOUS_ORIGIN_UNIFORM_WIRE_ENVELOPE,
  };
}

export const ANONYMOUS_ORIGIN_TABLE = [
  {
    id: "same-origin-get-without-origin",
    profile: ANONYMOUS_ORIGIN_PROFILE,
    request: request({ Host: EXACT_HOST }),
    expected: { kind: "admit", surface: "asset" },
    why: "D1",
  },
  {
    id: "origin-byte-equal-to-advertised-origin",
    profile: ANONYMOUS_ORIGIN_PROFILE,
    request: request({ Host: EXACT_HOST, Origin: EXACT_ORIGIN }),
    expected: { kind: "admit", surface: "asset" },
    why: "D1",
  },
  {
    id: "host-equals-advertised-authority",
    profile: ANONYMOUS_ORIGIN_PROFILE,
    request: request({ Host: EXACT_HOST }, "/assets/app.js"),
    expected: { kind: "admit", surface: "asset" },
    why: "D1",
  },
  {
    id: "non-loopback-origin",
    profile: ANONYMOUS_ORIGIN_PROFILE,
    request: request({ Host: EXACT_HOST, Origin: "http://192.0.2.10:8393" }),
    expected: refusal("Origin"),
    why: "D1",
  },
  {
    id: "origin-on-different-port",
    profile: ANONYMOUS_ORIGIN_PROFILE,
    request: request({ Host: EXACT_HOST, Origin: "http://127.0.0.1:8394" }),
    expected: refusal("Origin"),
    why: "D1",
  },
  {
    id: "origin-with-different-scheme",
    profile: ANONYMOUS_ORIGIN_PROFILE,
    request: request({ Host: EXACT_HOST, Origin: "https://127.0.0.1:8393" }),
    expected: refusal("Origin"),
    why: "D1",
  },
  {
    id: "non-loopback-host",
    profile: ANONYMOUS_ORIGIN_PROFILE,
    request: request({ Host: "192.0.2.10:8393" }),
    expected: refusal("Host"),
    why: "D1",
  },
  {
    id: "multiply-valued-host",
    profile: ANONYMOUS_ORIGIN_PROFILE,
    request: request({ Host: [EXACT_HOST, "192.0.2.10:8393"] }),
    expected: refusal("Host"),
    why: "D5",
  },
  {
    id: "multiply-valued-origin",
    profile: ANONYMOUS_ORIGIN_PROFILE,
    request: request({ Host: EXACT_HOST, Origin: [EXACT_ORIGIN, EXACT_ORIGIN] }),
    expected: refusal("Origin"),
    why: "D5",
  },
  {
    id: "forwarded-present",
    profile: ANONYMOUS_ORIGIN_PROFILE,
    request: request({
      Host: EXACT_HOST,
      Forwarded: "for=127.0.0.1;host=127.0.0.1:8393;proto=http",
    }),
    expected: refusal("Forwarded"),
    why: "D1",
  },
  {
    id: "x-forwarded-host-present",
    profile: ANONYMOUS_ORIGIN_PROFILE,
    request: request({
      Host: EXACT_HOST,
      "X-Forwarded-Host": EXACT_HOST,
    }),
    expected: refusal("X-Forwarded-Host"),
    why: "D1",
  },
  {
    id: "x-forwarded-for-present",
    profile: ANONYMOUS_ORIGIN_PROFILE,
    request: request({
      Host: EXACT_HOST,
      "X-Forwarded-For": "127.0.0.1",
    }),
    expected: refusal("X-Forwarded-For"),
    why: "D1",
  },
  {
    id: "x-forwarded-proto-present",
    profile: ANONYMOUS_ORIGIN_PROFILE,
    request: request({
      Host: EXACT_HOST,
      "X-Forwarded-Proto": "http",
    }),
    expected: refusal("X-Forwarded-Proto"),
    why: "D1",
  },
  {
    id: "syntactically-ambiguous-host-authority",
    profile: ANONYMOUS_ORIGIN_PROFILE,
    request: request({ Host: `${EXACT_HOST}, 192.0.2.10:8393` }),
    expected: refusal("Host"),
    why: "D5",
  },
  {
    id: "unicode-idn-host-spelling",
    profile: ANONYMOUS_ORIGIN_PROFILE,
    request: request({ Host: "１２７.０.０.１:8393" }),
    expected: refusal("Host"),
    why: "D5",
    tail: true,
  },
  {
    id: "ipv6-mapped-ipv4-host-spelling",
    profile: ANONYMOUS_ORIGIN_PROFILE,
    request: request({ Host: "[::ffff:127.0.0.1]:8393" }),
    expected: refusal("Host"),
    why: "D5",
    tail: true,
  },
  {
    id: "trailing-dot-host-spelling",
    profile: ANONYMOUS_ORIGIN_PROFILE,
    request: request({ Host: "127.0.0.1.:8393" }),
    expected: refusal("Host"),
    why: "D5",
    tail: true,
  },
  {
    id: "mixed-case-host-spelling",
    profile: ANONYMOUS_ORIGIN_PROFILE,
    request: request({ Host: "LoCaLhOsT:8393" }),
    expected: refusal("Host"),
    why: "D5",
    tail: true,
  },
  {
    id: "hexadecimal-numeric-host-spelling",
    profile: ANONYMOUS_ORIGIN_PROFILE,
    request: request({ Host: "0x7f.0.0.1:8393" }),
    expected: refusal("Host"),
    why: "D5",
    tail: true,
  },
] as const satisfies readonly AnonymousOriginFixture[];
