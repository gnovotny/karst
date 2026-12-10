import { projectAuthoredArguments, REST_PARAMETER_PREFIX } from "@karst/nf-interpreter/evaluator";
import { validateTransportTuple } from "@karst/server-operation";

import type { RouteEntry } from "./artifact.js";

/** The one host-side authored-argument projection rule implemented today. */
export const AUTHORED_ARGUMENT_PROJECTION_VERSION = 1 as const;

export interface ProjectionAdmissionFailure {
  readonly code:
    | "KST_ARGUMENT_PROJECTION_VERSION_UNSUPPORTED"
    | "KST_ARGUMENT_PROJECTION_PARAMS_INVALID";
  readonly fault: "system";
  readonly message: string;
}

function projectionFailure(
  route: RouteEntry,
  required: boolean,
): ProjectionAdmissionFailure | undefined {
  if (route.projectionVersion === undefined) {
    if (!required) return undefined;
    return {
      code: "KST_ARGUMENT_PROJECTION_VERSION_UNSUPPORTED",
      fault: "system",
      message: `route ${JSON.stringify(route.path)} is missing required projectionVersion`,
    };
  }
  if (route.projectionVersion !== AUTHORED_ARGUMENT_PROJECTION_VERSION) {
    return {
      code: "KST_ARGUMENT_PROJECTION_VERSION_UNSUPPORTED",
      fault: "system",
      message:
        `route ${JSON.stringify(route.path)} names unsupported projectionVersion ` +
        JSON.stringify(route.projectionVersion),
    };
  }
  if (!Array.isArray(route.params) || !route.params.every((param) => typeof param === "string")) {
    return {
      code: "KST_ARGUMENT_PROJECTION_PARAMS_INVALID",
      fault: "system",
      message: `route ${JSON.stringify(route.path)} projection params are not a string array`,
    };
  }
  const params = route.params;
  if (
    params.some(
      (param, index) => param.startsWith(REST_PARAMETER_PREFIX) && index !== params.length - 1,
    )
  ) {
    return {
      code: "KST_ARGUMENT_PROJECTION_PARAMS_INVALID",
      fault: "system",
      message: `route ${JSON.stringify(route.path)} projection params name a rest parameter before the last`,
    };
  }
  return undefined;
}

/** The transport contract of a server function's rest arguments. */
const REST_ARGUMENTS = Object.freeze({
  elements: Object.freeze([]),
  rest: Object.freeze({ kind: "server-function-argument" as const }),
});

/** Activation-time projection descriptor admission. */
export function projectionAdmissionFailure(
  route: RouteEntry,
): ProjectionAdmissionFailure | undefined {
  return projectionFailure(route, route.handler.kind === "module" || route.handler.kind === "nf");
}

class ProjectionMetadataError extends Error {
  readonly fault = "system" as const;

  constructor(
    readonly code: ProjectionAdmissionFailure["code"],
    message: string,
  ) {
    super(message);
    this.name = "ProjectionMetadataError";
  }
}

/**
 * Project the request payload onto the module export's authored parameters.
 * The descriptor is re-checked here even after activation: callers must fail
 * coded if a retained artifact is mutated or bypasses admission. There is no
 * `[ctx, payload]` vector — native module routes name projection metadata or
 * they do not run. A parameter named `ctx` is ordinary payload shadowing.
 */
export function moduleInvocationArguments(route: RouteEntry, payload: unknown): readonly unknown[] {
  const failure = projectionFailure(route, true);
  if (failure !== undefined) {
    throw new ProjectionMetadataError(failure.code, failure.message);
  }
  return projectAuthoredArguments(route.params!, payload, (values) => {
    const admitted = validateTransportTuple(values, REST_ARGUMENTS);
    return admitted.ok ? (admitted.value as readonly unknown[]) : null;
  });
}
