/**
 * The project service publish-boundary system fault, in its own module so the publisher,
 * the artifact derivations, and the artifact projections can all throw it
 * without an import cycle (`publish.ts` re-exports it, so every existing
 * `from "./publish"` importer is unchanged).
 */

/**
 * A publish-boundary SYSTEM fault: an invariant the gate should have upheld was
 * violated (an artifact row that disagrees with its own derivation), so publishing FAILS LOUD rather than serve a broken
 * artifact. This is deliberately CODE-LESS: none of these are a diagnostic with
 * a registered meaning (`docs/specs/diagnostics.md`), so no registered diagnostic code is
 * attached — reusing one (e.g. `KST_VERSION_NOT_FOUND`, registered for "unknown or retired
 * version") would silently repurpose a stable code's meaning, breaking
 * `explain()` for anyone who later looks it up. `fault: "system"` alone is the
 * shape callers (`submit`, publish-failure semantics) need to
 * distinguish this from a user-repairable rejection; message text is free to
 * name gate codes for diagnosis — only the fault's OWN `code` must never be
 * minted or borrowed.
 */
export class PublishError extends Error {
  readonly fault = "system" as const;
  constructor(message: string) {
    super(message);
    this.name = "PublishError";
  }
}
