export type ProviderCommandFailureReason =
  | "unknown-harness"
  | "invalid-provider-setting"
  | "client-missing"
  | "capability-unsupported"
  | "invalid-command-input"
  | "invalid-tool-roster";

export class ProviderCommandError extends Error {
  /** The failure text without the `agent provider:` framing, for re-reporting. */
  readonly detail: string;

  constructor(
    readonly reason: ProviderCommandFailureReason,
    detail: string,
  ) {
    super(`agent provider: ${reason}: ${detail}`);
    this.name = "ProviderCommandError";
    this.detail = detail;
  }
}
