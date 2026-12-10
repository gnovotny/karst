/** A coded deploy failure: what the deploy route reports, never carrying a token. */
export class CloudflareDeployError extends Error {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly repair: Readonly<{ id: string; params: Readonly<Record<string, unknown>> }>;
  constructor(
    code: string,
    fault: "user" | "system",
    message: string,
    repair: Readonly<{ id: string; params: Readonly<Record<string, unknown>> }>,
  ) {
    super(message);
    this.name = "CloudflareDeployError";
    this.code = code;
    this.fault = fault;
    this.repair = repair;
  }
}
