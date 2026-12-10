import { BROWSER_SHELL_PUBLICATION_FILES_V4 } from "@karst/nf-core/browser-publication-v4";

import { PLATFORM_MOUNT_PATHS, isStorageMountPath } from "./local-anonymous-perimeter.js";
import { QUERY_WIRE_PATH } from "./query-wire.js";
import { isReservedHostPath } from "./reserved-host-paths.js";
import { parseStorageHashPath } from "./storage-lane.js";
import { isServerFunctionPathname, serverFunctionIdFromPathname } from "./server-function-path.js";

export { isServerFunctionPathname, serverFunctionIdFromPathname };

export const APPLICATION_ROUTE_CLASSES = Object.freeze([
  "version-sensitive",
  "native-storage-read",
  "disabled-production-boot",
  "unclassified",
] as const);

export type ApplicationRouteClass = (typeof APPLICATION_ROUTE_CLASSES)[number];

export interface ApplicationRouteRequest {
  readonly method: string;
  /** Exact URL pathname, including its leading slash and excluding query/fragment. */
  readonly pathname: string;
}

export interface ApplicationRouteRegistrationCandidate {
  readonly id: string;
  readonly classification?: unknown;
  readonly pathnames: readonly string[];
  readonly matches: (request: ApplicationRouteRequest) => boolean;
}

export interface ApplicationRouteRegistration<Id extends string = string> {
  readonly id: Id;
  readonly classification: ApplicationRouteClass;
  /** Enumerated exact paths owned by this registration; predicate-only rows use `[]`. */
  readonly pathnames: readonly string[];
  readonly matches: (request: ApplicationRouteRequest) => boolean;
}

function isApplicationRouteClass(value: unknown): value is ApplicationRouteClass {
  return (
    typeof value === "string" && (APPLICATION_ROUTE_CLASSES as readonly string[]).includes(value)
  );
}

/**
 * Close a route-registration population before it can classify traffic.
 *
 * This runtime gate is deliberate: production route descriptors can also be
 * assembled by JavaScript/generated callers that do not receive TypeScript's
 * exhaustiveness check. A newly registered request entry without an explicit
 * class must refuse at module construction rather than fall through open.
 */
export function closeApplicationRoutePopulation(
  registrations: readonly ApplicationRouteRegistrationCandidate[],
): readonly ApplicationRouteRegistration[] {
  const ids = new Set<string>();
  const closed: ApplicationRouteRegistration[] = [];

  for (const registration of registrations) {
    if (registration.id.length === 0) {
      throw new TypeError("application route registration id is required");
    }
    if (ids.has(registration.id)) {
      throw new TypeError(`duplicate application route registration: ${registration.id}`);
    }
    if (!isApplicationRouteClass(registration.classification)) {
      throw new TypeError(
        `application route registration ${registration.id} requires a classification`,
      );
    }
    if (!Array.isArray(registration.pathnames)) {
      throw new TypeError(`application route registration ${registration.id} requires pathnames`);
    }
    const pathnames = registration.pathnames.map((pathname) => {
      if (
        typeof pathname !== "string" ||
        !pathname.startsWith("/") ||
        pathname.includes("?") ||
        pathname.includes("#")
      ) {
        throw new TypeError(
          `application route registration ${registration.id} has an invalid pathname`,
        );
      }
      return pathname;
    });
    if (typeof registration.matches !== "function") {
      throw new TypeError(`application route registration ${registration.id} requires a matcher`);
    }

    ids.add(registration.id);
    closed.push(
      Object.freeze({
        id: registration.id,
        classification: registration.classification,
        pathnames: Object.freeze(pathnames),
        matches: registration.matches,
      }),
    );
  }

  return Object.freeze(closed);
}

const exactPathnameMatcher = (
  methods: readonly string[] | "any",
  pathnames: readonly string[],
): ((request: ApplicationRouteRequest) => boolean) => {
  const paths = new Set(pathnames);
  const admittedMethods = methods === "any" ? undefined : new Set(methods);
  return ({ method, pathname }) =>
    paths.has(pathname) && (admittedMethods === undefined || admittedMethods.has(method));
};

function routePath(pathname: string): string | undefined {
  if (!pathname.startsWith("/") || pathname.includes("?") || pathname.includes("#")) {
    return undefined;
  }
  return pathname.slice(1);
}

const DISABLED_PRODUCTION_BOOT_PATHS = Object.freeze(
  BROWSER_SHELL_PUBLICATION_FILES_V4.map(({ servedPath }) => servedPath),
);
const HEALTH_PATH = `/${PLATFORM_MOUNT_PATHS.health}`;
const SERVER_FUNCTION_PATH = "/_server";
const QUERY_INGRESS_ROUTE_PATH = `/${QUERY_WIRE_PATH}`;
const PIN_POLICY_PATH = `/${PLATFORM_MOUNT_PATHS["pin-policy"]}`;
const STORAGE_UPLOAD_PATH = `/${PLATFORM_MOUNT_PATHS.storage}`;

/** HTTP entry methods other than POST, which the application-mutation row already owns. */
const HTTP_ENTRY_METHODS = new Set(["GET", "HEAD", "PUT", "PATCH", "DELETE", "OPTIONS"]);

const serverFunctionMatcher = (
  methods: readonly string[],
): ((request: ApplicationRouteRequest) => boolean) => {
  const admittedMethods = new Set(methods);
  return ({ method, pathname }) =>
    admittedMethods.has(method) && isServerFunctionPathname(pathname);
};

const APPLICATION_ROUTE_REGISTRATION_CANDIDATES = [
  {
    id: "disabled-production-boot",
    classification: "disabled-production-boot",
    pathnames: DISABLED_PRODUCTION_BOOT_PATHS,
    matches: exactPathnameMatcher("any", DISABLED_PRODUCTION_BOOT_PATHS),
  },
  {
    id: "production-asset-fallback",
    classification: "unclassified",
    pathnames: [],
    matches: ({ pathname }: ApplicationRouteRequest) => pathname.startsWith("/assets/"),
  },
  {
    id: "health",
    classification: "unclassified",
    pathnames: [HEALTH_PATH],
    matches: exactPathnameMatcher(["GET"], [HEALTH_PATH]),
  },
  {
    id: "storage-native-read",
    classification: "native-storage-read",
    pathnames: [],
    matches: ({ method, pathname }: ApplicationRouteRequest) => {
      if (method !== "GET" && method !== "HEAD") return false;
      const path = routePath(pathname);
      return path !== undefined && parseStorageHashPath(path) !== null;
    },
  },
  {
    id: "storage-upload",
    classification: "version-sensitive",
    pathnames: [STORAGE_UPLOAD_PATH],
    matches: exactPathnameMatcher(["POST"], [STORAGE_UPLOAD_PATH]),
  },
  {
    id: "storage-reserved-fallback",
    classification: "unclassified",
    pathnames: [],
    matches: ({ pathname }: ApplicationRouteRequest) => {
      const path = routePath(pathname);
      return path !== undefined && isStorageMountPath(path);
    },
  },
  {
    id: "query-ingress",
    classification: "version-sensitive",
    pathnames: [QUERY_INGRESS_ROUTE_PATH],
    matches: exactPathnameMatcher(["POST"], [QUERY_INGRESS_ROUTE_PATH]),
  },
  {
    id: "operation-ingress",
    classification: "version-sensitive",
    pathnames: [SERVER_FUNCTION_PATH],
    matches: serverFunctionMatcher(["POST"]),
  },
  {
    id: "server-read",
    classification: "version-sensitive",
    pathnames: [SERVER_FUNCTION_PATH],
    matches: serverFunctionMatcher(["GET", "HEAD"]),
  },
  {
    id: "pin-policy",
    classification: "version-sensitive",
    pathnames: [PIN_POLICY_PATH],
    matches: exactPathnameMatcher(["POST"], [PIN_POLICY_PATH]),
  },
  {
    id: "application-mutation",
    classification: "version-sensitive",
    pathnames: [],
    matches: ({ method, pathname }: ApplicationRouteRequest) =>
      method === "POST" && routePath(pathname) !== undefined,
  },
  {
    // A request an HTTP entry of the selected image may serve. Only the
    // pinned image's method table decides whether one does, so page navigations match too.
    id: "http-entry",
    classification: "version-sensitive",
    pathnames: [],
    matches: ({ method, pathname }: ApplicationRouteRequest) =>
      HTTP_ENTRY_METHODS.has(method) &&
      routePath(pathname) !== undefined &&
      !isReservedHostPath(pathname),
  },
] as const satisfies readonly ApplicationRouteRegistrationCandidate[];

export type ApplicationRouteRegistrationId =
  (typeof APPLICATION_ROUTE_REGISTRATION_CANDIDATES)[number]["id"];

/** The one enumerable production application-route population. Order is precedence. */
export const APPLICATION_ROUTE_POPULATION = closeApplicationRoutePopulation(
  APPLICATION_ROUTE_REGISTRATION_CANDIDATES,
) as readonly ApplicationRouteRegistration<ApplicationRouteRegistrationId>[];

const APPLICATION_ROUTE_BY_ID = new Map(
  APPLICATION_ROUTE_POPULATION.map((registration) => [registration.id, registration]),
);

export function applicationRouteMatches(
  id: ApplicationRouteRegistrationId,
  request: ApplicationRouteRequest,
): boolean {
  return APPLICATION_ROUTE_BY_ID.get(id)!.matches(request);
}

export function applicationRoutePathnames(id: ApplicationRouteRegistrationId): readonly string[] {
  return APPLICATION_ROUTE_BY_ID.get(id)!.pathnames;
}

export function classifyApplicationRequest(
  request: ApplicationRouteRequest,
): ApplicationRouteClass {
  for (const registration of APPLICATION_ROUTE_POPULATION) {
    if (registration.matches(request)) return registration.classification;
  }
  return "unclassified";
}
