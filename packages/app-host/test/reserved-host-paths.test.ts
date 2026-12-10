import { describe, expect, test } from "vitest";
import { BROWSER_HOST_ROOT } from "@karst/os/browser-layout";
import { BROWSER_SHELL_PUBLICATION_FILES_V4 } from "@karst/nf-core/browser-publication-v4";
import { ACCEPTED_SERVER_ARTIFACT_INTERNAL_PATH } from "../src/accepted-artifact-codec.js";
import { clientModuleUrl } from "@karst/atlas";
import { PLATFORM_MOUNT_PATHS } from "../src/local-anonymous-perimeter.js";
import { PROGRAM_SERVER_HOST_PREFIX } from "../src/program-server-host-protocol.js";
import { QUERY_WIRE_PATH } from "../src/query-wire.js";
import { isReservedHostPath, reservedHostPathV1 } from "../src/reserved-host-paths.js";
import { isServerFunctionPathname } from "../src/server-function-path.js";
import { UI_BOOTSTRAP_ROUTE_PREFIX } from "../src/ui-bootstrap-protocol.js";
import { UI_DELIVERY_HOST_PATHS_V1 } from "../src/ui-delivery-host-protocol.js";

describe("reserved host paths", () => {
  test("every path host and gateway dispatch claim is reserved", () => {
    const claimed = [
      ...Object.values(PLATFORM_MOUNT_PATHS)
        .filter((path) => path.length > 0)
        .map((path) => `/${path}`),
      `/${QUERY_WIRE_PATH}`,
      `${UI_BOOTSTRAP_ROUTE_PREFIX}/example`,
      "/_server/fn-id",
      ...BROWSER_SHELL_PUBLICATION_FILES_V4.map((file) => file.servedPath),
      clientModuleUrl("0".repeat(64)),
      "/m",
      `${PROGRAM_SERVER_HOST_PREFIX}call`,
      ACCEPTED_SERVER_ARTIFACT_INTERNAL_PATH,
      ...Object.values(UI_DELIVERY_HOST_PATHS_V1),
      BROWSER_HOST_ROOT,
      `${BROWSER_HOST_ROOT}/x`,
    ];
    expect(isServerFunctionPathname("/_server/fn-id")).toBe(true);
    expect(claimed.filter((path) => !isReservedHostPath(path))).toEqual([]);
  });

  test("pages may own `/`; parameters and catch-alls claim nothing outside a reserved prefix", () => {
    expect(reservedHostPathV1("/", "http")?.id).toBe("document");
    expect(reservedHostPathV1("/", "page")).toBeUndefined();
    expect(reservedHostPathV1("/m/:id", "page")?.id).toBe("client-modules");
    expect(reservedHostPathV1("/storage/*rest", "http")?.id).toBe("storage");
    expect(reservedHostPathV1("/health", "page")?.id).toBe("health");
    for (const path of [
      "/:slug",
      "/*rest",
      "/api/users",
      "/healthz",
      "/mx",
      "/auth/login",
      "/.well-known/jwks.json",
    ]) {
      expect(reservedHostPathV1(path, "http"), path).toBeUndefined();
    }
  });
});
