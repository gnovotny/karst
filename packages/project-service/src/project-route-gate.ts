/**
 * The auth gate's route table: what each browser-port route needs of its caller. Pure, built from
 * the constants dispatch matches, and loaded only with auth enabled (`loadProjectRouteGate`).
 * Dispatch compares paths exactly apart from the prefixes here, so a spelling that misses its row
 * also misses its route. `project-route-gate.test.ts` walks every path constant and sweeps
 * dispatch's matchers.
 */
import type { PlatformRole } from "@karst/auth";
import { BROWSER_SHELL_ASSET_ROOT } from "@karst/os/browser-layout";
import { PREVIEW_PATH_V1, PREVIEW_STYLE_PATH_V1 } from "@karst/browser-shell/preview-protocol";
import {
  PROGRAM_GENERATION_PATHS_V1,
  PROGRAM_PATHS_V1,
} from "@karst/browser-shell/program-protocol";
import {
  PROJECT_BOOTSTRAP_RECOVERY_PATH,
  PROJECT_RELOAD_TARGET_CANCEL_PATH,
  PROJECT_RELOAD_TARGET_PATH,
} from "@karst/browser-shell/project-bootstrap-protocol";
import {
  INTERPRETED_SUCCESSOR_PATH_V1,
  PROJECT_BROWSER_ATTACHMENT_STATUS_PATH,
  PROJECT_BROWSER_DIAGNOSTIC_PATH,
  PROJECT_BROWSER_PAGE_EVENTS_PATH,
  PROJECT_BROWSER_PATHS_V1,
} from "@karst/browser-shell/project-browser-protocol";
import { PROJECT_UI_DELIVERY_PATHS_V1 } from "@karst/browser-shell/project-ui-delivery-protocol";
import { STREAM_MUX_CONTROL_PATH, STREAM_MUX_PATH } from "@karst/browser-shell/stream-mux-protocol";
import { CONVERSATION_PATHS_V1 } from "@karst/chat/protocol";
import {
  SETTINGS_COMMANDS_PATH,
  SETTINGS_LAUNCH_PATH,
  SETTINGS_LOGIN_ANSWER_PATH,
  SETTINGS_LOGIN_PATH,
  SETTINGS_PATH,
} from "@karst/chat/settings-protocol";
import { ACCOUNTS_COMMANDS_PATH } from "@karst/helm/accounts-protocol";
import { CONFIGURATION_COMMANDS_PATH } from "@karst/helm/configuration-protocol";
import { PROJECT_DEPLOY_PATH } from "@karst/helm/project-deploy-protocol";
import { PROJECT_EXPORT_PATH } from "@karst/helm/project-export-protocol";
import { PROJECT_LOGS_PATH } from "@karst/helm/project-logs-protocol";
import { PROJECT_RESOURCES_PATH } from "@karst/helm/project-resources-protocol";
import { PROJECT_REPLAY_PATH } from "@karst/chat/replay";
import {
  PROJECT_RESET_PATH,
  PROJECT_RESTART_PATH,
  PROJECT_STATUS_PATH,
} from "@karst/helm/project-protocol";
import { SECRETS_COMMANDS_PATH } from "@karst/helm/secrets-protocol";
import { PROGRAM_WORKSPACE_PATHS_V1 } from "@karst/helm/workspace-protocol";
import { DEPENDENCY_COMMANDS_PATH, HISTORY_PATHS } from "./author-routes.js";

// Behind this module's seam, so a service with auth disabled loads neither it nor its protocol.
export { projectAccountsRoute } from "./project-accounts-route.js";

/** `authenticated`: any signed-in account, with or without a platform role. */
export type RouteRequirement = "none" | "authenticated" | PlatformRole;

/** A signed-in caller; `role` is null when they hold none. Null in place of this is signed out. */
export interface RouteCaller {
  readonly role: PlatformRole | null;
}

export interface RouteRow {
  readonly name: string;
  readonly requires: RouteRequirement;
}

interface RouteTableRow extends RouteRow {
  readonly exact?: readonly string[];
  /** Each ends in `/`, so it never claims a sibling that only starts with the same letters. */
  readonly prefix?: readonly string[];
}

const ROUTE_TABLE: readonly RouteTableRow[] = [
  {
    name: "page delivery",
    requires: "none",
    exact: [
      ...Object.values(PROJECT_BROWSER_PATHS_V1),
      PROJECT_BROWSER_DIAGNOSTIC_PATH,
      PROJECT_BROWSER_PAGE_EVENTS_PATH,
      PROJECT_BOOTSTRAP_RECOVERY_PATH,
      PROJECT_RELOAD_TARGET_PATH,
      PROJECT_RELOAD_TARGET_CANCEL_PATH,
      INTERPRETED_SUCCESSOR_PATH_V1,
      ...Object.values(PROJECT_UI_DELIVERY_PATHS_V1),
    ],
    // Content-addressed: these name their bytes, and a page's first paint needs all three.
    prefix: [BROWSER_SHELL_ASSET_ROOT, "/__karst/style/", "/__karst/stylesheet/"],
  },
  // A tab's one carrier and its control batches. Each inner request is gated on its own path when
  // `handle` runs it, so a signed-out page still reads its feed and refresh through the mux.
  { name: "stream mux", requires: "none", exact: [STREAM_MUX_PATH, STREAM_MUX_CONTROL_PATH] },
  { name: "sign-in", requires: "none", exact: ["/__karst/sign-in"], prefix: ["/__karst/auth/"] },
  {
    name: "application requests",
    requires: "none",
    exact: ["/_server", "/storage"],
    prefix: ["/_server/", "/storage/", "/assets/"],
  },
  // Content-addressed application, program and shell modules and client data.
  { name: "client modules", requires: "none", prefix: ["/m/"] },
  // Every `client-debug` file sits here (`isProjectDebugArtifactPath`), published or retained: the
  // source snapshots and their maps. A module's `sourceMappingURL` still resolves to it.
  { name: "authored source maps", requires: "author", prefix: ["/m/debug/"] },
  // Program client code runs in each visitor's page. Which programs a caller reaches is per program
  // (`readsProgram`, checked past this table), so a project program costs a page no session read.
  {
    name: "program mounts",
    requires: "none",
    exact: [
      ...Object.values(PROGRAM_PATHS_V1),
      PROGRAM_GENERATION_PATHS_V1.resolveName,
      PROGRAM_GENERATION_PATHS_V1.generation,
    ],
  },
  // Any account authors its own programs; `writesProgram`, past this table, decides which program.
  {
    name: "program authoring",
    requires: "authenticated",
    exact: [
      PROGRAM_GENERATION_PATHS_V1.generate,
      PROGRAM_GENERATION_PATHS_V1.cancel,
      PROGRAM_GENERATION_PATHS_V1.repair,
      PROGRAM_GENERATION_PATHS_V1.retry,
      PROGRAM_GENERATION_PATHS_V1.save,
      PROGRAM_GENERATION_PATHS_V1.release,
      PROGRAM_GENERATION_PATHS_V1.reset,
    ],
    prefix: ["/__karst/program/questions/"],
  },
  // Any account reaches its own program chats; which rows and creates is per caller, past this table
  // (`conversationsReachedBy`). Below the author tier a create of a dev or app chat answers as this
  // table once did, and a frame stream carries no history or project activity.
  {
    name: "conversations",
    requires: "authenticated",
    exact: Object.values(CONVERSATION_PATHS_V1),
    prefix: [`${CONVERSATION_PATHS_V1.collection}/`],
  },
  // Its text reaches the authoring agent through `read_programs`. A signed-out caller must not
  // write it, since counts stay forgeable by whoever can post; its `code`, `phase` and `cause` are
  // closed vocabularies, so any account's page carries no free token.
  {
    name: "attachment status",
    requires: "authenticated",
    exact: [PROJECT_BROWSER_ATTACHMENT_STATUS_PATH],
  },
  {
    name: "project authoring",
    requires: "author",
    exact: [
      SETTINGS_PATH,
      SETTINGS_LAUNCH_PATH,
      SETTINGS_COMMANDS_PATH,
      SETTINGS_LOGIN_PATH,
      SETTINGS_LOGIN_ANSWER_PATH,
      HISTORY_PATHS.commands,
      DEPENDENCY_COMMANDS_PATH,
      CONFIGURATION_COMMANDS_PATH,
      PREVIEW_PATH_V1,
      PREVIEW_STYLE_PATH_V1,
      PROJECT_LOGS_PATH,
      PROJECT_RESOURCES_PATH,
      PROJECT_REPLAY_PATH,
      PROJECT_STATUS_PATH,
      PROGRAM_GENERATION_PATHS_V1.helmRepair,
      ...Object.values(PROGRAM_WORKSPACE_PATHS_V1),
    ],
    prefix: ["/__karst/application/"],
  },
  {
    name: "project control",
    requires: "admin",
    exact: [
      SECRETS_COMMANDS_PATH,
      PROJECT_RESTART_PATH,
      PROJECT_RESET_PATH,
      PROJECT_EXPORT_PATH,
      PROJECT_DEPLOY_PATH,
      ACCOUNTS_COMMANDS_PATH,
    ],
  },
];

/** Everything else under `/__karst/`: `/__karst/internal/*`, and whatever a later route forgets. */
export const UNCLASSIFIED_ROUTE: RouteRow = Object.freeze({
  name: "unclassified",
  requires: "admin",
});

/** The application's own namespace: documents, public files and HTTP entries. */
const OUTSIDE_KARST: RouteRow = Object.freeze({ name: "application paths", requires: "none" });

const RANK: Readonly<Record<RouteRequirement, number>> = {
  none: 0,
  authenticated: 1,
  author: 2,
  admin: 3,
};

const EXACT_ROWS: ReadonlyMap<string, RouteRow> = new Map(
  ROUTE_TABLE.flatMap((row) => (row.exact ?? []).map((path) => [path, row] as const)),
);

/** Strongest first, so a path under two prefixes takes the stronger row. */
const PREFIX_ROWS = [...ROUTE_TABLE]
  .sort((a, b) => RANK[b.requires] - RANK[a.requires])
  .flatMap((row) => (row.prefix ?? []).map((prefix) => [prefix, row] as const));

/** Takes the pathname dispatch matches: `new URL(request.url).pathname`. */
export function classifyRoute(pathname: string): RouteRow {
  const exact = EXACT_ROWS.get(pathname);
  if (exact !== undefined) return exact;
  for (const [prefix, row] of PREFIX_ROWS) if (pathname.startsWith(prefix)) return row;
  return pathname.startsWith("/__karst/") ? UNCLASSIFIED_ROUTE : OUTSIDE_KARST;
}

function refusal(status: number, body: object): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

/** The refusal for a caller, null signed out, below what a route needs; `undefined` admits them. */
export function routeRefusal(
  requires: Exclude<RouteRequirement, "none">,
  caller: RouteCaller | null,
): Response | undefined {
  if (caller === null) {
    return refusal(401, {
      code: "KST_SIGN_IN_REQUIRED",
      fault: "user",
      message: "Sign in to use this route.",
      repair: { id: "re-authenticate", params: {} },
    });
  }
  if (requires === "authenticated") return undefined;
  if (caller.role !== null && RANK[caller.role] >= RANK[requires]) return undefined;
  return refusal(403, {
    code: "KST_ROLE_REQUIRED",
    fault: "user",
    message: `This route needs the ${requires} role.`,
    repair: { id: "request-platform-role", params: { role: requires } },
  });
}
