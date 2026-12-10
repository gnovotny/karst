/**
 * Golden route-separation cases for.
 *
 * `credential` states the route's authority posture, not whether a particular
 * synthetic request happened to carry one.
 */

export type RosterDecision = "D2";
export type RosterEntryKind = "mount" | "artifact-route";
export type RosterExposure = "end-user" | "operator" | "not-exposed";
export type RosterRefusalReason =
  | "unknown-route"
  | "inactive-version"
  | "non-exposed-route"
  | "platform-route"
  | "operator-route";

export interface RosterRefusalEnvelope {
  readonly status: 403;
  readonly body: {
    readonly ok: false;
    readonly code: "KST_ANONYMOUS_REQUEST_REFUSED";
    readonly fault: "user";
    readonly message: "not authorized";
  };
}

export type RosterExpected =
  | {
      readonly classification: "anonymous-admit";
      readonly surface: "asset" | "operation" | "query";
    }
  | {
      readonly classification:
        | "operator-perimeter"
        | "mount-perimeter"
        | "closed";
      readonly recordOnlyCause: {
        readonly code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN";
        readonly phase: "route-separation";
        readonly reason: RosterRefusalReason;
      };
      readonly wireEnvelope: RosterRefusalEnvelope;
    }
  | {
      readonly classification: "pending";
      readonly task: "health-posture" | "auth-on-posture";
    };

export interface AnonymousRosterFixture {
  readonly id: string;
  readonly kind: RosterEntryKind;
  readonly route: string;
  readonly exposure: RosterExposure;
  readonly credential: "none" | "mount" | "operator";
  readonly serving: "active" | "inactive" | "not-declared";
  readonly expected: RosterExpected;
  readonly why: RosterDecision;
}

const UNIFORM_REFUSAL_ENVELOPE: RosterRefusalEnvelope = {
  status: 403,
  body: {
    ok: false,
    code: "KST_ANONYMOUS_REQUEST_REFUSED",
    fault: "user",
    message: "not authorized",
  },
};

export const ANONYMOUS_ROSTER_TABLE = [
  {
    id: "health-pending",
    kind: "mount",
    route: "/health",
    exposure: "not-exposed",
    credential: "none",
    serving: "active",
    expected: {
      classification: "pending",
      task: "health-posture",
    },
    why: "D2",
  },
  {
    id: "storage",
    kind: "mount",
    route: "/storage",
    exposure: "not-exposed",
    credential: "mount",
    serving: "active",
    expected: {
      classification: "mount-perimeter",
      recordOnlyCause: {
        code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
        phase: "route-separation",
        reason: "platform-route",
      },
      wireEnvelope: UNIFORM_REFUSAL_ENVELOPE,
    },
    why: "D2",
  },
  {
    id: "server-operation",
    kind: "mount",
    route: "_server",
    exposure: "end-user",
    credential: "none",
    serving: "active",
    expected: { classification: "anonymous-admit", surface: "operation" },
    why: "D2",
  },
  {
    id: "platform-query",
    kind: "mount",
    route: "_server/query-refresh",
    exposure: "end-user",
    credential: "none",
    serving: "active",
    expected: { classification: "anonymous-admit", surface: "query" },
    why: "D2",
  },
  {
    id: "platform-pin-policy",
    kind: "mount",
    route: "platform/pin-policy",
    exposure: "operator",
    credential: "operator",
    serving: "active",
    expected: {
      classification: "operator-perimeter",
      recordOnlyCause: {
        code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
        phase: "route-separation",
        reason: "operator-route",
      },
      wireEnvelope: UNIFORM_REFUSAL_ENVELOPE,
    },
    why: "D2",
  },
  {
    id: "active-initial-html",
    kind: "artifact-route",
    route: "/",
    exposure: "end-user",
    credential: "none",
    serving: "active",
    expected: { classification: "anonymous-admit", surface: "asset" },
    why: "D2",
  },
  {
    id: "active-declared-static-asset",
    kind: "artifact-route",
    route: "/assets/app.js",
    exposure: "end-user",
    credential: "none",
    serving: "active",
    expected: { classification: "anonymous-admit", surface: "asset" },
    why: "D2",
  },
  {
    id: "active-non-exposed-operation",
    kind: "artifact-route",
    route: "admin/rebuild",
    exposure: "not-exposed",
    credential: "operator",
    serving: "active",
    expected: {
      classification: "operator-perimeter",
      recordOnlyCause: {
        code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
        phase: "route-separation",
        reason: "non-exposed-route",
      },
      wireEnvelope: UNIFORM_REFUSAL_ENVELOPE,
    },
    why: "D2",
  },
  {
    id: "inactive-version-end-user-operation",
    kind: "artifact-route",
    route: "versions/version:old/todo/create",
    exposure: "end-user",
    credential: "none",
    serving: "inactive",
    expected: {
      classification: "closed",
      recordOnlyCause: {
        code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
        phase: "route-separation",
        reason: "inactive-version",
      },
      wireEnvelope: UNIFORM_REFUSAL_ENVELOPE,
    },
    why: "D2",
  },
  {
    id: "unknown-route",
    kind: "artifact-route",
    route: "unknown/route",
    exposure: "not-exposed",
    credential: "operator",
    serving: "not-declared",
    expected: {
      classification: "closed",
      recordOnlyCause: {
        code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
        phase: "route-separation",
        reason: "unknown-route",
      },
      wireEnvelope: UNIFORM_REFUSAL_ENVELOPE,
    },
    why: "D2",
  },
] as const satisfies readonly AnonymousRosterFixture[];
