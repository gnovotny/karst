import { describe, expect, it } from "vitest";

import {
  APPLICATION_ROUTE_CLASSES,
  APPLICATION_ROUTE_POPULATION,
  applicationRouteMatches,
  applicationRoutePathnames,
  classifyApplicationRequest,
  closeApplicationRoutePopulation,
  isServerFunctionPathname,
  type ApplicationRouteClass,
  type ApplicationRouteRequest,
} from "../src/application-route-classification.js";

const HASH = `sha256-${"a".repeat(64)}`;

const EXPECTED_REGISTRATION_CENSUS = [
  ["disabled-production-boot", "disabled-production-boot"],
  ["production-asset-fallback", "unclassified"],
  ["health", "unclassified"],
  ["storage-native-read", "native-storage-read"],
  ["storage-upload", "version-sensitive"],
  ["storage-reserved-fallback", "unclassified"],
  ["query-ingress", "version-sensitive"],
  ["operation-ingress", "version-sensitive"],
  ["server-read", "version-sensitive"],
  ["pin-policy", "version-sensitive"],
  ["application-mutation", "version-sensitive"],
  ["http-entry", "version-sensitive"],
] as const satisfies readonly (readonly [string, ApplicationRouteClass])[];

const FIXED_PRODUCTION_BOOT_PATHS = [
  "/",
  "/assets/shell.js",
  "/assets/boot-guard.js",
  "/assets/shell.css",
  "/assets/nf.json",
  "/assets/routes.json",
  "/assets/catalog.json",
] as const;

function registration(
  id: string,
  classification: ApplicationRouteClass,
): {
  readonly id: string;
  readonly classification: ApplicationRouteClass;
  readonly pathnames: readonly string[];
  readonly matches: (request: ApplicationRouteRequest) => boolean;
} {
  return {
    id,
    classification,
    pathnames: Object.freeze([`/${id}`]),
    matches: (request) => request.pathname === `/${id}`,
  };
}

describe("application route population", () => {
  it("closes the four application route classes", () => {
    expect(APPLICATION_ROUTE_CLASSES).toEqual([
      "version-sensitive",
      "native-storage-read",
      "disabled-production-boot",
      "unclassified",
    ]);
    expect(Object.isFrozen(APPLICATION_ROUTE_CLASSES)).toBe(true);
  });

  it("censuses every production request entry independently", () => {
    expect(APPLICATION_ROUTE_POPULATION.map((entry) => [entry.id, entry.classification])).toEqual(
      EXPECTED_REGISTRATION_CENSUS,
    );
  });

  it("pins the complete fixed production boot population", () => {
    expect(applicationRoutePathnames("disabled-production-boot")).toEqual(
      FIXED_PRODUCTION_BOOT_PATHS,
    );
  });

  it("refuses a registered route without a classification", () => {
    expect(() =>
      closeApplicationRoutePopulation([
        {
          id: "future-unclassified-entry",
          pathnames: ["/future-unclassified-entry"],
          matches: () => true,
        },
      ]),
    ).toThrow(/future-unclassified-entry.*classification/);
  });

  it("refuses duplicate registration identities", () => {
    expect(() =>
      closeApplicationRoutePopulation([
        registration("duplicate", "unclassified"),
        registration("duplicate", "version-sensitive"),
      ]),
    ).toThrow(/duplicate application route registration.*duplicate/);
  });

  it("routes exact POST /_server/query-refresh before the function handler", () => {
    const refresh = { method: "POST", pathname: "/_server/query-refresh" };
    expect(applicationRouteMatches("query-ingress", refresh)).toBe(true);
    expect(applicationRouteMatches("operation-ingress", refresh)).toBe(false);
    expect(isServerFunctionPathname("/_server/query-refresh")).toBe(false);
    expect(isServerFunctionPathname("/_server")).toBe(true);
    expect(
      applicationRouteMatches("query-ingress", {
        method: "POST",
        pathname: "/platform/query",
      }),
    ).toBe(false);
    expect(applicationRoutePathnames("query-ingress")).toEqual(["/_server/query-refresh"]);
  });

  it("freezes the population, its descriptors, and their enumerated paths", () => {
    expect(Object.isFrozen(APPLICATION_ROUTE_POPULATION)).toBe(true);
    for (const entry of APPLICATION_ROUTE_POPULATION) {
      expect(Object.isFrozen(entry), entry.id).toBe(true);
      expect(Object.isFrozen(entry.pathnames), entry.id).toBe(true);
    }
  });
});

describe("classifyApplicationRequest", () => {
  it.each([
    ["POST", "/_server"],
    ["GET", "/_server"],
    ["POST", "/_server/data/nf%3Atasks%3Acreate%40wire"],
    ["GET", "/_server/data/nf%3Atasks%3Alist%40wire"],
    ["HEAD", "/_server/nf%3Atasks%3Alist%40wire"],
    ["POST", "/_server/query-refresh"],
    ["POST", "/storage"],
    ["POST", "/push"],
    ["POST", "/platform/pin-policy"],
    ["POST", "/tasks:create"],
    ["POST", "/files:metadata"],
    ["POST", "/future/backend-dependent"],
    // A non-POST method on a non-reserved path may reach an HTTP entry.
    ["DELETE", "/tasks:create"],
    ["GET", "/tasks:list"],
    ["OPTIONS", "/api/users"],
  ])("classifies %s %s as version-sensitive", (method, pathname) => {
    expect(classifyApplicationRequest({ method, pathname })).toBe("version-sensitive");
  });

  it.each(["GET", "HEAD"])(
    "classifies exact %s storage content addresses as native immutable reads",
    (method) => {
      expect(
        classifyApplicationRequest({
          method,
          pathname: `/storage/${HASH}`,
        }),
      ).toBe("native-storage-read");
    },
  );

  it.each(
    FIXED_PRODUCTION_BOOT_PATHS.flatMap((pathname) =>
      ["GET", "HEAD", "POST"].map((method) => [method, pathname] as const),
    ),
  )("always disables fixed production boot route %s %s", (method, pathname) => {
    expect(classifyApplicationRequest({ method, pathname })).toBe("disabled-production-boot");
  });

  it.each([
    ["GET", "/health"],
    ["GET", "/assets/application-logo.svg"],
    ["GET", `/storage/${"a".repeat(64)}`],
    ["GET", `/storage/sha256-${"A".repeat(64)}`],
    ["GET", `/storage/sha256-${"a".repeat(63)}`],
    ["GET", `/storage/sha256-${"a".repeat(65)}`],
    ["POST", `/storage/${HASH}`],
    ["POST", "/storage/not-a-route"],
    // The grant endpoint is retired; it falls into the reserved storage fallback.
    ["POST", "/storage/grant"],
    ["TRACE", "/tasks:create"],
    ["get", `/storage/${HASH}`],
    ["GET", `/storage/${HASH}/`],
    ["GET", `/storage/${HASH}?download=1`],
    ["GET", `storage/${HASH}`],
    ["DELETE", "/_server/data/nf%3Atasks%3Acreate%40wire"],
  ])("refuses unclassified request %s %s", (method, pathname) => {
    expect(classifyApplicationRequest({ method, pathname })).toBe("unclassified");
  });

  it("does not let the generic successor route swallow reserved storage paths", () => {
    expect(
      classifyApplicationRequest({
        method: "POST",
        pathname: "/storage/successor",
      }),
    ).toBe("unclassified");
    expect(
      classifyApplicationRequest({
        method: "POST",
        pathname: "/successor/storage",
      }),
    ).toBe("version-sensitive");
  });

  it("leaves the author namespace reservation to the gateway chokepoint", () => {
    expect(
      classifyApplicationRequest({
        method: "GET",
        pathname: "/__karst/author/events",
      }),
    ).toBe("unclassified");
    expect(
      classifyApplicationRequest({
        method: "POST",
        pathname: "/__karst/author/client-state",
      }),
    ).toBe("version-sensitive");
  });
});
