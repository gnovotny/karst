/**
 * Still-refused / admitted perimeter table. Re-measure indistinguishability
 * after the shell is served. `before` is evidence, not decoration —
 * `unverified-before` is not a regression. `health` and JWKS stay public.
 * Uniform KST_ANONYMOUS_REQUEST_REFUSED: unknown route, unauthorized class, pre-ready.
 * Coded KST_SERVER_OPERATION_INPUT_REFUSED: bodies that pass the gate and fail validation.
 * `/_server` is admitted; `authored-mutation-route` is not.
 */

export type BeforeEvidence = "verified-live-2026-07-28" | "unverified-before";

export type RefusalExpectation =
  | {
      /** Byte-identical uniform refusal — body AND header-name order. */
      readonly kind: "uniform-refusal";
      readonly status: 403;
      readonly envelope: "ANONYMOUS_REFUSAL_ENVELOPE";
    }
  | {
      /** A deliberate public exception. Not part of the uniformity claim. */
      readonly kind: "public";
      readonly status: 200;
      readonly why: string;
    }
  | {
      /** The same refusal body carried by Solid's required error headers. */
      readonly kind: "solid-refusal";
      readonly status: 403;
      readonly envelope: "ANONYMOUS_REFUSAL_ENVELOPE";
      readonly why: string;
    }
  | {
      /**
       * The one anonymous surface that ADMITS. Not part of the
       * uniformity claim either — but for the opposite reason to `public`.
       * A `public` row is outside the refusing set because it never had a
       * credential to check; an `admitted` row is outside it because the
       * request carried an occurrence the publishing artifact declares
       * A body that reaches this mount and fails the check gets
       * the `coded-refusal` above, not the uniform envelope — the uniform set
       * is the PRE-dispatch one, which this mount's pre-ready row
       * is still a member of.
       */
      readonly kind: "admitted";
      readonly status: 200;
      readonly why: string;
    }
  | {
      /** The unconditional non-POST gate above every platform POST mount. */
      readonly kind: "method-refused";
      readonly status: 405;
      readonly code: "KST_HTTP_METHOD_NOT_ALLOWED";
      readonly why: string;
    };

export interface StillRefusedFixture {
  readonly id: string;
  /** Request path as the host sees it — no leading slash. */
  readonly requestPath: string;
  readonly method: "GET" | "POST";
  /** Does the route exist at all? Both answers must be indistinguishable. */
  readonly routeExists: boolean;
  readonly expected: RefusalExpectation;
  readonly before: BeforeEvidence;
  readonly note: string;
  /**
   * Which request BODY this row is about.
   *
   * Absent means "no body, or the body is irrelevant": true of every GET row
   * and of the corpus's whole set. It exists because the five `/_server`
   * rows share ONE path and are separated by their reference or arguments, so a table
   * without this field could not drive them.
   *
   * CONSUMER. `browser-shell-corpus.test.ts` now reads this field to
   * build each POST body and reads `hostState` to select an active or genuinely
   * pre-ready production-composed host. The driver compares uniform rows to the
   * `unknown-route` control and separately proves coded rows distinguishable.
   * `before` remains the historical evidence for the earlier measurement.
   */
  readonly bodyVariant?:
    | "declared-occurrence"
    | "wrong-callable"
    | "query-valid"
    | "query-scope-claim"
    | "query-query-scope-claim";
  /**
   * The serving state the host must be in for this row to mean
   * anything. Absent means `active`. The `pre-ready` row cannot be reached by
   * sending a different body: the fixture has to stand the host up before it
   * serves, which is why the state is data here rather than a comment.
   */
  readonly hostState?: "active" | "pre-ready";
}

export const STILL_REFUSED_TABLE: readonly StillRefusedFixture[] = Object.freeze([
  {
    id: "unknown-route",
    requestPath: "unknown/route",
    method: "GET",
    routeExists: false,
    expected: { kind: "uniform-refusal", status: 403, envelope: "ANONYMOUS_REFUSAL_ENVELOPE" },
    before: "verified-live-2026-07-28",
    note: "The control. If this ever differs from a real route's refusal, the perimeter has become an enumeration oracle.",
  },
  {
    id: "versioned-artifact-route",
    requestPath: "versions/version:old/todo/create",
    method: "GET",
    routeExists: true,
    expected: { kind: "uniform-refusal", status: 403, envelope: "ANONYMOUS_REFUSAL_ENVELOPE" },
    before: "verified-live-2026-07-28",
    note: "A real route on a real version — indistinguishable from the unknown one above.",
  },
  {
    id: "artifact-operator-route",
    requestPath: "admin/rebuild",
    method: "GET",
    routeExists: true,
    expected: { kind: "uniform-refusal", status: 403, envelope: "ANONYMOUS_REFUSAL_ENVELOPE" },
    before: "verified-live-2026-07-28",
    note: "Operator surface. Admits with a bearer; anonymous must never distinguish it.",
  },
  {
    id: "removed-push-route",
    requestPath: "push",
    method: "GET",
    routeExists: false,
    expected: { kind: "uniform-refusal", status: 403, envelope: "ANONYMOUS_REFUSAL_ENVELOPE" },
    before: "verified-live-2026-07-28",
    note: "A removed platform path receives the same anonymous refusal as other unknown routes.",
  },
  {
    id: "authored-mutation-route",
    requestPath: "todo/create",
    method: "GET",
    routeExists: true,
    expected: { kind: "uniform-refusal", status: 403, envelope: "ANONYMOUS_REFUSAL_ENVELOPE" },
    before: "verified-live-2026-07-28",
    note: "An authored route on the active version. STAYS REFUSED after S20c, and the S20b note that implied otherwise was wrong: S20c admits `/_server`, not authored routes. Invoking an operation goes through the native Solid endpoint with a verified server reference; reaching the authored route directly is still an unauthorized request and must answer the uniform envelope. If this row ever flips, the perimeter has grown a second door.",
  },
  {
    id: "operation-ingress",
    requestPath: "_server",
    method: "POST",
    routeExists: true,
    expected: {
      kind: "admitted",
      status: 200,
      why: "T5C composes the HTTP-neutral invocation service behind Solid's /_server endpoint. It admits only a server reference declared by the pinned artifact.",
    },
    bodyVariant: "declared-occurrence",
    before: "unverified-before",
    note: "The admitted native Solid operation control. Its server-reference id comes from the pinned artifact and its body is Solid JSON format 8. The pre-ready row below proves this endpoint does not bypass the serving gate.",
  },
  {
    id: "operation-ingress-wrong-callable",
    requestPath: "_server",
    method: "POST",
    routeExists: true,
    expected: {
      kind: "uniform-refusal",
      status: 403,
      envelope: "ANONYMOUS_REFUSAL_ENVELOPE",
    },
    bodyVariant: "wrong-callable",
    before: "unverified-before",
    note: "An unknown Solid server-reference id is refused before operation admission and remains indistinguishable from an unknown route.",
  },
  {
    id: "operation-ingress-pre-ready",
    requestPath: "_server",
    method: "POST",
    routeExists: true,
    expected: {
      kind: "solid-refusal",
      status: 403,
      envelope: "ANONYMOUS_REFUSAL_ENVELOPE",
      why: "The body remains uniform while Solid's reserved endpoint carries its required transport error headers.",
    },
    bodyVariant: "declared-occurrence",
    hostState: "pre-ready",
    before: "unverified-before",
    note: "#327: the pre-ready refusal must fire on EVERY anonymous mount, and this is the first leg where this mount's branch is reachable in production (host.ts:1466-1485, the #serving.pin() catch). Not a state the other rows can reach — the fixture must actually stand the host up before it serves.",
  },
  {
    id: "query-ingress",
    requestPath: "_server/query-refresh",
    method: "POST",
    routeExists: true,
    expected: {
      kind: "uniform-refusal",
      status: 403,
      envelope: "ANONYMOUS_REFUSAL_ENVELOPE",
    },
    bodyVariant: "query-valid",
    before: "unverified-before",
    note: "An unknown or inactive binding never produces ready; the attach is a pre-header uniform refusal.",
  },
  {
    id: "query-ingress-pre-ready",
    requestPath: "_server/query-refresh",
    method: "POST",
    routeExists: true,
    expected: {
      kind: "uniform-refusal",
      status: 403,
      envelope: "ANONYMOUS_REFUSAL_ENVELOPE",
    },
    bodyVariant: "query-valid",
    hostState: "pre-ready",
    before: "unverified-before",
    note: "Before a serving pin exists, the query mount remains in the byte-identical route-existence refusal set.",
  },
  {
    id: "query-ingress-scope-claim",
    requestPath: "_server/query-refresh",
    method: "POST",
    routeExists: true,
    expected: {
      kind: "uniform-refusal",
      status: 403,
      envelope: "ANONYMOUS_REFUSAL_ENVELOPE",
    },
    bodyVariant: "query-scope-claim",
    before: "unverified-before",
    note: "The exact-key DTO gate catches `scope`, which is deliberately absent from the general attachment-claim roster.",
  },
  {
    id: "query-ingress-query-scope-claim",
    requestPath: "_server/query-refresh",
    method: "POST",
    routeExists: true,
    expected: {
      kind: "uniform-refusal",
      status: 403,
      envelope: "ANONYMOUS_REFUSAL_ENVELOPE",
    },
    bodyVariant: "query-query-scope-claim",
    before: "unverified-before",
    note: "The general anonymous attachment gate recognizes `queryScope` as KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN internally; before stream headers it still projects the frozen public refusal.",
  },
  {
    id: "query-ingress-wrong-method",
    requestPath: "_server/query-refresh",
    method: "GET",
    routeExists: true,
    expected: { kind: "uniform-refusal", status: 403, envelope: "ANONYMOUS_REFUSAL_ENVELOPE" },
    before: "unverified-before",
    note:
      "GET on the query mount is NOT a 405. On the anonymous surface the route " +
      "classification runs BEFORE the shared method gate (the measured lane " +
      "order), so GET answers the uniform 403 and only HEAD/OPTIONS/PUT/DELETE reach " +
      "KST_HTTP_METHOD_NOT_ALLOWED. This row was first written expecting 405 — from the mount's position " +
      "in the ladder rather than from the measured lane order — and the corpus caught " +
      "it. What it actually pins is stronger: the query route does not become a " +
      "METHOD-BASED ENUMERATION ORACLE. GET stays uniform across this mount and an " +
      "unknown route alike, which is the classification rule holding within a method.",
  },
  {
    id: "pin-policy-mount",
    requestPath: "platform/pin-policy",
    method: "POST",
    routeExists: true,
    expected: { kind: "uniform-refusal", status: 403, envelope: "ANONYMOUS_REFUSAL_ENVELOPE" },
    before: "unverified-before",
    note: "Operator pin policy. In the set because a new 200 route is exactly when operator mounts get re-checked.",
  },
  {
    id: "storage-object",
    requestPath: "storage/0000000000000000000000000000000000000000000000000000000000000000",
    method: "GET",
    routeExists: true,
    expected: { kind: "uniform-refusal", status: 403, envelope: "ANONYMOUS_REFUSAL_ENVELOPE" },
    before: "unverified-before",
    note: "The storage lane owns its own credentials (host.ts:1311-1321) and takes precedence over artifacts. Shares the asset lane's shape, so it is the nearest neighbour to the route this leg changes.",
  },


  // ---- deliberate public exceptions — NOT part of the uniformity claim ------
  {
    id: "health",
    requestPath: "health",
    method: "GET",
    routeExists: true,
    expected: { kind: "public", status: 200, why: "Liveness is intentionally public; the enablement table pins its exact body." },
    before: "unverified-before",
    note: "Listed so nobody 'fixes' it into a 403. It is outside the refusing set by design.",
  },
]);

/** The subset the indistinguishability claim is actually over. */
export const UNIFORM_REFUSAL_ROWS: readonly StillRefusedFixture[] = Object.freeze(
  STILL_REFUSED_TABLE.filter((row) => row.expected.kind === "uniform-refusal"),
);
