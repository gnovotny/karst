/**
 * Anonymous perimeter enablement fixtures.
 *
 * These tables deliberately describe both the already-landed direct-host
 * behavior and the production-composition behavior that production composition adds. Rows
 * marked `s20a` stay executable but skipped until their owning task lands.
 */

export type FixtureAvailability = "landed" | "measured" | "s20a";
export type Presence = "absent" | "present";
export type BearerPosture = "absent" | "valid";
export type CompositionPath = "direct" | "main";

export type CompositionAuthorityExpected =
  | {
      readonly kind: "boot";
      readonly posture: "legacy-bearer-host" | "enabled-without-ingress";
      readonly healthBody:
        | '{"ok":true}'
        | '{"ok":true,"tenantId":"anonymous-enablement-table","serving":null}';
    }
  | {
      readonly kind: "http";
      readonly status: 200 | 403;
    }
  | {
      readonly kind: "boot-refusal";
      readonly code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN";
      readonly fault: "system";
      readonly repair: {
        readonly id: "report-system-fault";
        readonly params: {
          readonly phase: "route-separation";
          readonly reason:
            | "record-sink-missing"
            | "ingress-without-profile";
        };
      };
    }
  | {
      readonly kind: "composition-exclusion";
      readonly excluded: "operation-ingress";
    };

export interface CompositionAuthorityFixture {
  readonly id: string;
  readonly profile: Presence;
  readonly recordSink: Presence;
  readonly ingress: Presence;
  readonly bearer: BearerPosture;
  readonly compositionPath: CompositionPath;
  readonly expected: CompositionAuthorityExpected;
  readonly availability: FixtureAvailability;
}

export const ANONYMOUS_COMPOSITION_AUTHORITY_TABLE = [
  {
    id: "direct-legacy-anonymous",
    profile: "absent",
    recordSink: "absent",
    ingress: "absent",
    bearer: "absent",
    compositionPath: "direct",
    expected: {
      kind: "boot",
      posture: "legacy-bearer-host",
      healthBody:
        '{"ok":true,"tenantId":"anonymous-enablement-table","serving":null}',
    },
    availability: "landed",
  },
  {
    id: "direct-legacy-bearer",
    profile: "absent",
    recordSink: "absent",
    ingress: "absent",
    bearer: "valid",
    compositionPath: "direct",
    expected: {
      kind: "boot",
      posture: "legacy-bearer-host",
      healthBody:
        '{"ok":true,"tenantId":"anonymous-enablement-table","serving":null}',
    },
    availability: "landed",
  },
  {
    id: "direct-profile-without-sink",
    profile: "present",
    recordSink: "absent",
    ingress: "absent",
    bearer: "absent",
    compositionPath: "direct",
    expected: {
      kind: "boot-refusal",
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: {
          phase: "route-separation",
          reason: "record-sink-missing",
        },
      },
    },
    availability: "landed",
  },
  {
    id: "direct-profile-and-ingress-without-sink",
    profile: "present",
    recordSink: "absent",
    ingress: "present",
    bearer: "absent",
    compositionPath: "direct",
    expected: {
      kind: "boot-refusal",
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: {
          phase: "route-separation",
          reason: "record-sink-missing",
        },
      },
    },
    availability: "landed",
  },
  {
    id: "direct-ingress-without-profile-anonymous",
    profile: "absent",
    recordSink: "absent",
    ingress: "present",
    bearer: "absent",
    compositionPath: "direct",
    expected: { kind: "http", status: 200 },
    availability: "landed",
  },
  {
    id: "direct-ingress-without-profile-bearer",
    profile: "absent",
    recordSink: "present",
    ingress: "present",
    bearer: "valid",
    compositionPath: "direct",
    expected: { kind: "http", status: 200 },
    availability: "landed",
  },
  {
    id: "main-ingress-without-profile-anonymous",
    profile: "absent",
    recordSink: "absent",
    ingress: "present",
    bearer: "absent",
    compositionPath: "main",
    expected: {
      kind: "boot-refusal",
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: {
          phase: "route-separation",
          reason: "ingress-without-profile",
        },
      },
    },
    availability: "s20a",
  },
  {
    id: "main-ingress-without-profile-bearer",
    profile: "absent",
    recordSink: "present",
    ingress: "present",
    bearer: "valid",
    compositionPath: "main",
    expected: {
      kind: "boot-refusal",
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: {
          phase: "route-separation",
          reason: "ingress-without-profile",
        },
      },
    },
    availability: "s20a",
  },
  {
    id: "direct-enabled-without-ingress",
    profile: "present",
    recordSink: "present",
    ingress: "absent",
    bearer: "absent",
    compositionPath: "direct",
    expected: {
      kind: "boot",
      posture: "enabled-without-ingress",
      healthBody: '{"ok":true}',
    },
    availability: "landed",
  },
  {
    id: "direct-enabled-invocation-anonymous",
    profile: "present",
    recordSink: "present",
    ingress: "present",
    bearer: "absent",
    compositionPath: "direct",
    expected: { kind: "http", status: 200 },
    availability: "landed",
  },
  {
    id: "direct-enabled-ingress-bearer",
    profile: "present",
    recordSink: "present",
    ingress: "present",
    bearer: "valid",
    compositionPath: "direct",
    expected: { kind: "http", status: 200 },
    availability: "landed",
  },
  {
    id: "main-profile-without-record-sink",
    profile: "present",
    recordSink: "absent",
    ingress: "absent",
    bearer: "absent",
    compositionPath: "main",
    expected: {
      kind: "boot-refusal",
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: {
          phase: "route-separation",
          reason: "record-sink-missing",
        },
      },
    },
    availability: "s20a",
  },
  {
    id: "main-enabled-without-ingress-anonymous",
    profile: "present",
    recordSink: "present",
    ingress: "absent",
    bearer: "absent",
    compositionPath: "main",
    expected: {
      kind: "boot",
      posture: "enabled-without-ingress",
      healthBody: '{"ok":true}',
    },
    availability: "s20a",
  },
  {
    id: "main-enabled-without-ingress",
    profile: "present",
    recordSink: "present",
    ingress: "absent",
    bearer: "valid",
    compositionPath: "main",
    expected: {
      kind: "boot",
      posture: "enabled-without-ingress",
      healthBody: '{"ok":true}',
    },
    availability: "s20a",
  },
  {
    id: "main-enabled-operation-ingress-excluded",
    profile: "present",
    recordSink: "present",
    ingress: "present",
    bearer: "absent",
    compositionPath: "main",
    expected: {
      kind: "composition-exclusion",
      excluded: "operation-ingress",
    },
    availability: "s20a",
  },
] as const satisfies readonly CompositionAuthorityFixture[];

export interface ReadinessUnderProfileFixture {
  readonly id: string;
  readonly profile: Presence;
  readonly bearer: BearerPosture;
  readonly wire: {
    readonly status: 200;
    readonly body:
      | '{"ok":true}'
      | '{"ok":true,"tenantId":"anonymous-enablement-table","serving":null}';
  };
  readonly availability: FixtureAvailability;
}

export const READINESS_UNDER_PROFILE_TABLE = [
  {
    id: "profile-absent-bearer-absent",
    profile: "absent",
    bearer: "absent",
    wire: {
      status: 200,
      body: '{"ok":true,"tenantId":"anonymous-enablement-table","serving":null}',
    },
    availability: "landed",
  },
  {
    id: "profile-absent-bearer-valid",
    profile: "absent",
    bearer: "valid",
    wire: {
      status: 200,
      body: '{"ok":true,"tenantId":"anonymous-enablement-table","serving":null}',
    },
    availability: "landed",
  },
  {
    id: "profile-present-bearer-absent",
    profile: "present",
    bearer: "absent",
    wire: { status: 200, body: '{"ok":true}' },
    availability: "landed",
  },
  {
    id: "profile-present-bearer-valid",
    profile: "present",
    bearer: "valid",
    wire: {
      status: 200,
      body: '{"ok":true,"tenantId":"anonymous-enablement-table","serving":null}',
    },
    availability: "s20a",
  },
] as const satisfies readonly ReadinessUnderProfileFixture[];

export const ENABLEMENT_BODY_HEADER_NAMES = [
  "connection",
  "content-type",
  "date",
  "transfer-encoding",
] as const;

export const ENABLEMENT_HEAD_HEADER_NAMES = [
  "connection",
  "content-type",
  "date",
] as const;

export const ENABLEMENT_BODY_HEADER_VALUES = [
  ["connection", "close"],
  ["content-type", "application/json"],
  ["transfer-encoding", "chunked"],
] as const;

export const ENABLEMENT_HEAD_HEADER_VALUES = [
  ["connection", "close"],
  ["content-type", "application/json"],
] as const;

export interface AnonymousSurfaceFixture {
  readonly id: string;
  readonly compositionPath: CompositionPath;
  readonly method: "GET" | "HEAD" | "POST";
  readonly path: string;
  readonly expected: {
    readonly status: number;
    readonly body: string;
    readonly headerNames: readonly string[];
    readonly headerValues: readonly (readonly [string, string])[];
  };
  readonly availability: FixtureAvailability;
}

const UNIFORM_REFUSAL = {
  status: 403,
  body: '{"ok":false,"code":"KST_ANONYMOUS_REQUEST_REFUSED","fault":"user","message":"not authorized"}',
  headerNames: ENABLEMENT_BODY_HEADER_NAMES,
  headerValues: ENABLEMENT_BODY_HEADER_VALUES,
} as const;

const SOLID_UNIFORM_REFUSAL = {
  status: 403,
  body: UNIFORM_REFUSAL.body,
  headerNames: [
    ...ENABLEMENT_BODY_HEADER_NAMES,
    "x-server-function-error",
    "x-server-function-format",
  ].sort(),
  headerValues: [
    ...ENABLEMENT_BODY_HEADER_VALUES,
    ["x-server-function-error", "true"] as const,
    ["x-server-function-format", "8"] as const,
  ].sort(([left], [right]) => left.localeCompare(right)),
} as const;

const UNIFORM_HEAD_REFUSAL = {
  status: 405,
  body: "",
  headerNames: ENABLEMENT_HEAD_HEADER_NAMES,
  headerValues: ENABLEMENT_HEAD_HEADER_VALUES,
} as const;

export const ANONYMOUS_SURFACE_TABLE = [
  {
    id: "initial-html-without-asset-subject",
    compositionPath: "direct",
    method: "GET",
    path: "/",
    expected: UNIFORM_REFUSAL,
    availability: "measured",
  },
  {
    id: "server-operation",
    compositionPath: "direct",
    method: "POST",
    path: "/_server",
    expected: SOLID_UNIFORM_REFUSAL,
    availability: "landed",
  },
  {
    id: "platform-pin-policy",
    compositionPath: "direct",
    method: "POST",
    path: "/platform/pin-policy",
    expected: UNIFORM_REFUSAL,
    availability: "landed",
  },
  {
    id: "push",
    compositionPath: "direct",
    method: "POST",
    path: "/push",
    expected: UNIFORM_REFUSAL,
    availability: "landed",
  },
  {
    id: "storage",
    compositionPath: "direct",
    method: "POST",
    path: "/storage",
    expected: UNIFORM_REFUSAL,
    availability: "landed",
  },
  {
    id: "health",
    compositionPath: "direct",
    method: "GET",
    path: "/health",
    expected: {
      status: 200,
      body: '{"ok":true}',
      headerNames: ENABLEMENT_BODY_HEADER_NAMES,
      headerValues: ENABLEMENT_BODY_HEADER_VALUES,
    },
    availability: "landed",
  },
  {
    id: "initial-html-head-measured",
    compositionPath: "direct",
    method: "HEAD",
    path: "/",
    expected: UNIFORM_HEAD_REFUSAL,
    availability: "measured",
  },
  {
    id: "platform-pin-policy-get-measured",
    compositionPath: "direct",
    method: "GET",
    path: "/platform/pin-policy",
    expected: UNIFORM_REFUSAL,
    availability: "measured",
  },
  {
    id: "platform-pin-policy-head-measured",
    compositionPath: "direct",
    method: "HEAD",
    path: "/platform/pin-policy",
    expected: UNIFORM_HEAD_REFUSAL,
    availability: "measured",
  },
  {
    id: "push-get-measured",
    compositionPath: "direct",
    method: "GET",
    path: "/push",
    expected: UNIFORM_REFUSAL,
    availability: "measured",
  },
  {
    id: "push-head-measured",
    compositionPath: "direct",
    method: "HEAD",
    path: "/push",
    expected: UNIFORM_HEAD_REFUSAL,
    availability: "measured",
  },
  {
    id: "storage-get-measured",
    compositionPath: "direct",
    method: "GET",
    path: "/storage",
    expected: UNIFORM_REFUSAL,
    availability: "measured",
  },
  {
    id: "storage-head-measured",
    compositionPath: "direct",
    method: "HEAD",
    path: "/storage",
    expected: UNIFORM_HEAD_REFUSAL,
    availability: "measured",
  },
  {
    id: "unknown-route-get-measured",
    compositionPath: "direct",
    method: "GET",
    path: "/no-such-route-xyz",
    expected: UNIFORM_REFUSAL,
    availability: "measured",
  },
  {
    id: "unknown-route-head-measured",
    compositionPath: "direct",
    method: "HEAD",
    path: "/no-such-route-xyz",
    expected: UNIFORM_HEAD_REFUSAL,
    availability: "measured",
  },
] as const satisfies readonly AnonymousSurfaceFixture[];
