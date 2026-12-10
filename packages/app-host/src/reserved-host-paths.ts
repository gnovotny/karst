/**
 * Host-owned URL paths: one table for admission and dispatch. Rows are
 * built from the constants host and gateway dispatch already use; `reserved-host-paths.test.ts`
 * checks that every mount, boot file and protocol path those owners serve is reserved here.
 * Browser-safe: admission runs inside the browser profile too.
 */
import { BROWSER_HOST_ROOT } from "@karst/os/browser-layout";
import { PLATFORM_MOUNT_PATHS } from "./local-anonymous-perimeter.js";

export interface ReservedHostPathRowV1 {
  readonly id: string;
  /** `exact` reserves the path; `prefix` reserves the path and everything beneath it. */
  readonly kind: "exact" | "prefix";
  readonly path: string;
  /** `http` rows bind HTTP entries only: an `index.tsx` page at `/` is legal. */
  readonly scope: "http" | "all";
}

const row = (
  id: string,
  kind: ReservedHostPathRowV1["kind"],
  path: string,
  scope: ReservedHostPathRowV1["scope"] = "all",
) => Object.freeze({ id, kind, path, scope });

export const RESERVED_HOST_PATHS_V1: readonly ReservedHostPathRowV1[] = Object.freeze([
  // The document and boot publication: `/` is the asset mount's initial HTML.
  row("document", "exact", "/", "http"),
  row("assets", "prefix", "/assets"),
  // Native client modules (`artifact-image.ts` `isClientModuleRequestPath`).
  row("client-modules", "prefix", "/m"),
  row("health", "exact", `/${PLATFORM_MOUNT_PATHS.health}`),
  row("storage", "prefix", `/${PLATFORM_MOUNT_PATHS.storage}`),
  // Server functions, the query ingress and the UI bootstrap.
  row("server-functions", "prefix", `/${PLATFORM_MOUNT_PATHS["operation-ingress"]}`),
  // The `platform` namespace that holds `platform/pin-policy`.
  row("platform", "prefix", `/${PLATFORM_MOUNT_PATHS["pin-policy"].split("/")[0]!}`),
  // Gateway, program server and internal artifact protocol paths.
  row("karst", "prefix", "/__karst"),
  row("browser-host", "prefix", BROWSER_HOST_ROOT),
]);

/**
 * The reserved row a served path falls under, for a page (`page`) or an HTTP entry (`http`). A
 * route pattern is checked as its literal text: `/m/:id` falls under `/m`, while a top-level
 * parameter or catch-all such as `/:slug` or `/*rest` claims no reserved path.
 */
export function reservedHostPathV1(
  path: string,
  scope: "page" | "http",
): ReservedHostPathRowV1 | undefined {
  return RESERVED_HOST_PATHS_V1.find(
    (reserved) =>
      (reserved.scope === "all" || scope === "http") &&
      (path === reserved.path ||
        (reserved.kind === "prefix" && path.startsWith(`${reserved.path}/`))),
  );
}

/**
 * The reserved row the root URL of a `public/` file falls under (`public/health` publishes at
 * `/health`). The asset mount serves `/assets/*` itself, so a public file there is served.
 */
export function publicFileReservedHostPathV1(
  servedPath: string,
): ReservedHostPathRowV1 | undefined {
  const reserved = reservedHostPathV1(servedPath, "page");
  return reserved?.id === "assets" ? undefined : reserved;
}

/** Whether host dispatch owns a request path before any application route. */
export function isReservedHostPath(path: string): boolean {
  return reservedHostPathV1(path, "http") !== undefined;
}
