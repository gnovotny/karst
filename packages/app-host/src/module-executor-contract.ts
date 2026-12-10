import { CATALOG_RUNTIME_DEPENDENCIES } from "@karst/catalog/runtime-dependencies";
import { SOLID_ECOSYSTEM as SOLID } from "@karst/catalog/solid-ecosystem";
import { INTERPRETER_ABI } from "@karst/nf-interpreter/evaluator";

/** Stable executable-environment identity without loading worker/server machinery. */
export const MODULE_EXECUTOR_ABI = "module-executor/2";

export type ModuleInvocationContextMode = "node-async-local" | "explicit-browser";

/**
 * The value the parent stores in an interpreted invocation's cancel cell at its semantic deadline;
 * any other cancellation stores 1. The Worker refuses a deadline cancellation KST_SERVER_DEADLINE_EXCEEDED.
 */
export const CANCELLED_AT_DEADLINE = 2;

/** The browser compiler and runtime must agree on explicit invocation propagation. */
export const BROWSER_MODULE_EMITTER_ABI = "server-module-emitter/6+browser-explicit/2";

export function moduleInvocationContextModeForEmitter(
  emitterAbi: string,
): ModuleInvocationContextMode {
  return emitterAbi === BROWSER_MODULE_EMITTER_ABI ? "explicit-browser" : "node-async-local";
}

/**
 * drizzle-orm entries authored server modules may import. The executor resolves each to the one
 * drizzle instance its runtime uses; any other entry would load a second copy.
 */
export const AUTHORED_DRIZZLE_ORM_SPECIFIERS: ReadonlySet<string> = new Set([
  "drizzle-orm",
  "drizzle-orm/pg-core",
]);
const MODULE_EXECUTOR_CATALOG_ABI = CATALOG_RUNTIME_DEPENDENCIES.join(",");

export const MODULE_EXECUTOR_ENVIRONMENT_ABI = [
  "module-executor-environment/2",
  `executor=${MODULE_EXECUTOR_ABI}`,
  `interpreter=${INTERPRETER_ABI}`,
  `node=${process.versions.node}`,
  `v8=${process.versions.v8}`,
  `modules=${process.versions.modules ?? "unavailable"}`,
  `napi=${process.versions.napi ?? "unavailable"}`,
  `platform=${process.platform}`,
  `arch=${process.arch}`,
  `solid=@karst/solid-kernel@${SOLID["solid-js"]}+@solidjs/web@${SOLID["@solidjs/web"]}`,
  "solid-entry=server",
  // UI-bearing images share one Router instance (`@solidjs/router` and `/server`) across server
  // modules, UI modules and their packages.
  `router=@solidjs/router@${SOLID["@solidjs/router"]}`,
  "drizzle-orm=1.0.0-rc.5",
  "esbuild=0.28.1",
  `catalog=${MODULE_EXECUTOR_CATALOG_ABI}`,
].join(";");

export function moduleExecutorEnvironmentAbiForContext(mode: ModuleInvocationContextMode): string {
  return mode === "explicit-browser"
    ? `${MODULE_EXECUTOR_ENVIRONMENT_ABI};invocation-context=explicit-browser/1`
    : MODULE_EXECUTOR_ENVIRONMENT_ABI;
}

export type ModuleUnavailableReason =
  | "invalid-layout"
  | "package-unavailable"
  | "activation-failed"
  | "worker-crashed"
  | "version-not-loaded"
  | "route-not-loaded"
  | "disposing"
  | "disposal-timeout";

export class ModuleUnavailableError extends Error {
  readonly code = "KST_SERVER_MODULE_UNAVAILABLE" as const;
  readonly fault = "system" as const;
  readonly repair: {
    readonly id: "republish-version";
    readonly params: {
      readonly version: string;
      readonly reason: ModuleUnavailableReason;
      readonly module?: string;
      readonly specifier?: string;
    };
  };

  constructor(
    version: string,
    reason: ModuleUnavailableReason,
    detail: string,
    fields: { readonly module?: string; readonly specifier?: string } = {},
  ) {
    super(`KST_SERVER_MODULE_UNAVAILABLE: server module unavailable: ${detail}`);
    this.name = "ModuleUnavailableError";
    this.repair = {
      id: "republish-version",
      params: { version, reason, ...fields },
    };
  }
}
