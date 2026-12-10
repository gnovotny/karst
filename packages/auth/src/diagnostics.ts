// The auth package's coded refusals. `@karst/auth` is a leaf, so it builds its own bodies in the
// gateway's diagnostic shape instead of importing a project-service helper.

/** Why the account store could not serve; the `reason` param of KST_ACCOUNT_STORE_UNAVAILABLE. */
export type AccountStoreFaultReason =
  | "store-fault"
  | "open-failed"
  | "secret-unreadable"
  | "format-version"
  | "pending-migrations"
  | "own-table-changed";

function accountStoreDiagnostic(reason: AccountStoreFaultReason, message: string) {
  return Object.freeze({
    code: "KST_ACCOUNT_STORE_UNAVAILABLE",
    fault: "system" as const,
    message,
    repair: Object.freeze({ id: "report-system-fault", params: Object.freeze({ reason }) }),
  });
}

/** Refuses opening a store; start reports it and the port never listens. */
export class AccountStoreRefusal extends Error {
  readonly code: string;
  readonly fault: "system";
  readonly repair: {
    readonly id: string;
    readonly params: { readonly reason: AccountStoreFaultReason };
  };
  readonly directory: string;

  constructor(directory: string, reason: AccountStoreFaultReason, detail: string) {
    const diagnostic = accountStoreDiagnostic(
      reason,
      `Account store ${directory} refused (${reason}): ${detail}. ` +
        `Recovery: delete ${directory} and restart; this loses accounts and sessions, not project data.`,
    );
    super(diagnostic.message);
    this.name = "AccountStoreRefusal";
    this.code = diagnostic.code;
    this.fault = diagnostic.fault;
    this.repair = diagnostic.repair;
    this.directory = directory;
  }
}

export const STORE_UNAVAILABLE_MESSAGE =
  "The account store is unavailable. This is a server fault, not a signed-out state; retry once it recovers.";
export const MAIL_UNDELIVERED_MESSAGE =
  "The login code could not be sent, and no account changed. Request a new code once mail recovers.";

/** The answer to any store fault while serving. It carries no detail and never reads as anonymous. */
export function accountStoreUnavailableResponse(): Response {
  return Response.json(accountStoreDiagnostic("store-fault", STORE_UNAVAILABLE_MESSAGE), {
    status: 503,
    headers: { "cache-control": "no-store" },
  });
}

/** A login code never left. The store is fine, and the terminal names the transport's error. */
export function mailDeliveryFailedResponse(): Response {
  return Response.json(
    {
      code: "KST_LOGIN_MAIL_FAILED",
      fault: "system",
      message: MAIL_UNDELIVERED_MESSAGE,
      repair: { id: "report-system-fault", params: {} },
    },
    { status: 503, headers: { "cache-control": "no-store" } },
  );
}

/**
 * The longest `name` and `email` an account can be created with, in UTF-16 code units
 * (`string.length`). The user assertion carries both in a request header, so one long value must
 * not break every request its user makes, and no route changes either after creation.
 */
export const ACCOUNT_NAME_MAX_LENGTH = 256;
export const ACCOUNT_EMAIL_MAX_LENGTH = 320;

export type AdmissionRefusalCode =
  | "KST_SIGN_UP_REFUSED"
  | "KST_INVITE_LINK_INVALID"
  | "KST_OIDC_ORIGIN_INSECURE"
  | "KST_OIDC_EMAIL_UNVERIFIED"
  | "KST_ACCOUNT_DETAILS_TOO_LONG";

export const ADMISSION_REFUSALS: Readonly<
  Record<
    AdmissionRefusalCode,
    { readonly status: number; readonly repairId: string; readonly message: string }
  >
> = {
  KST_SIGN_UP_REFUSED: {
    status: 403,
    repairId: "request-new-invite",
    message:
      "Sign-up is not admitted: this project needs a valid invite, and until an admin exists, its admin link.",
  },
  KST_INVITE_LINK_INVALID: {
    status: 400,
    repairId: "request-new-invite",
    message: "This invite or admin link is invalid, expired, used, or for another email address.",
  },
  KST_OIDC_ORIGIN_INSECURE: {
    status: 400,
    repairId: "use-loopback-profile",
    message:
      "OIDC sign-in needs an https advertised origin or a loopback address; providers refuse a plain HTTP redirect to any other host.",
  },
  KST_OIDC_EMAIL_UNVERIFIED: {
    status: 403,
    repairId: "re-authenticate",
    message:
      "The identity provider has not verified this email address, so no account was created. Verify it with the provider, or sign in with an email code.",
  },
  KST_ACCOUNT_DETAILS_TOO_LONG: {
    status: 400,
    repairId: "shorten-account-details",
    message: `No account was created: the name is over ${ACCOUNT_NAME_MAX_LENGTH} characters or the email over ${ACCOUNT_EMAIL_MAX_LENGTH}. Use shorter ones; with single sign-on both come from the provider.`,
  },
};

/** A coded refusal. The caller appends whatever cookies the refusal clears. */
export function admissionRefusalResponse(code: AdmissionRefusalCode): Response {
  const { status, repairId, message } = ADMISSION_REFUSALS[code];
  return Response.json(
    { code, fault: "user", message, repair: { id: repairId, params: {} } },
    { status, headers: { "cache-control": "no-store" } },
  );
}
