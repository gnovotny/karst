/**
 * Process-private proof that authored-site publication material came from the
 * retained preparer attempt. The structural publication never crosses the
 * accepted-history commit boundary.
 */
export interface VerifiedAcceptedAuthoredSiteAttemptV1 {
  readonly kind: "verified-accepted-authored-site-attempt";
  readonly target: Readonly<{
    readonly rosterId: `b3:${string}`;
    readonly correspondenceId?: `pci1_b3:${string}`;
  }>;
}

interface AcceptedAuthoredSiteAttemptBinding {
  readonly prepared: object;
  readonly occurrence: object;
  readonly publication: unknown;
}

const bindings = new WeakMap<
  VerifiedAcceptedAuthoredSiteAttemptV1,
  AcceptedAuthoredSiteAttemptBinding
>();

/** @internal Called only by the project revision preparer composition. */
export function mintVerifiedAcceptedAuthoredSiteAttemptV1(
  prepared: object,
  occurrence: object,
  publication: unknown,
  target: VerifiedAcceptedAuthoredSiteAttemptV1["target"],
): VerifiedAcceptedAuthoredSiteAttemptV1 {
  const attempt = Object.freeze({
    kind: "verified-accepted-authored-site-attempt" as const,
    target: Object.freeze({ ...target }),
  });
  bindings.set(attempt, Object.freeze({ prepared, occurrence, publication }));
  return attempt;
}

/** @internal Called synchronously by accepted history before queued work or input snapshots. */
export function acceptedAuthoredSitePublicationFromAttemptV1(
  attempt: unknown,
  prepared: object,
  occurrence: object,
): unknown {
  if (attempt === null || typeof attempt !== "object") {
    throw new TypeError("accepted authored-site attempt is absent");
  }
  const binding = bindings.get(attempt as VerifiedAcceptedAuthoredSiteAttemptV1);
  if (binding === undefined || binding.prepared !== prepared || binding.occurrence !== occurrence) {
    throw new TypeError(
      "accepted authored-site attempt is not owned by the exact prepared occurrence",
    );
  }
  return binding.publication;
}
