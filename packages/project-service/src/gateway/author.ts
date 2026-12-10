/**
 * Serving's half of the author request port: the author routes (`isAuthorRoute`) cross to authoring
 * as data once the perimeter admitted them. The Host and Origin checks and the route gate ran in
 * `handle`; this adds the page's issued client and reads who the caller is.
 */
import { PROGRAM_GENERATION_PATHS_V1 } from "@karst/browser-shell/program-protocol";
import { APP_STYLESHEET_PATHS_V1 } from "@karst/helm/app-stylesheet-protocol";
import { CONFIGURATION_COMMANDS_PATH } from "@karst/helm/configuration-protocol";
import { APPLICATION_PROJECTION_PATHS_V1 } from "@karst/helm/projection-protocol";
import { SECRETS_COMMANDS_PATH } from "@karst/helm/secrets-protocol";
import { PROGRAM_WORKSPACE_PATHS_V1 } from "@karst/helm/workspace-protocol";
import {
  type AuthorIdentityV1,
  type AuthorReleaseV1,
  DEPENDENCY_COMMANDS_PATH,
  HISTORY_PATHS,
  isAuthorRoute,
} from "../author-routes.js";
import {
  type BrowserClientState,
  cursorKey,
  cursorOf,
  type GatewayCore,
  type GatewayPage,
  type GatewayRequest,
  type GatewayRouted,
  text,
} from "./shared.js";

/** The caller as data, from the request's one session read; null with auth disabled. */
export async function authorIdentity(
  core: GatewayCore,
  rq: GatewayRequest,
): Promise<AuthorIdentityV1 | Response> {
  if (core.options.auth === undefined) return null;
  const identity = await rq.requestIdentity(core.options.auth);
  return identity.kind === "fault" ? identity.response : identity;
}

/**
 * The releases a page may still select, in the order a generate's mount site prefers them: the
 * page's mounted UI release, its installed occurrence, its committed release, the recent releases
 * and the active one. Source-only edits can share executable bytes, so the first issued occurrence
 * of the site's image wins.
 */
function selectableReleases(core: GatewayCore, client: BrowserClientState): AuthorReleaseV1[] {
  const installed =
    client.installed === undefined ? undefined : core.recent.get(cursorKey(client.installed));
  return [
    ...(client.uiMount === undefined ? [] : [client.uiMount.selected]),
    ...(installed === undefined ? [] : [installed]),
    ...(client.uiCommittedRelease === undefined ? [] : [client.uiCommittedRelease]),
    ...core.recent.values(),
    ...(core.active === null ? [] : [core.active]),
  ]
    .filter((release) => client.issued.has(cursorKey(cursorOf(release.record.promotionCursor))))
    .map((release) => ({
      clientImageId: release.publication.receipt.clientImageId,
      acceptedRevisionId: release.record.acceptedRevisionId,
      acceptedRecordId: release.record.acceptedRecordId,
    }));
}

export function authorRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): GatewayRouted {
  return isAuthorRoute(rq.pathname) ? forward(core, rq, page) : undefined;
}

async function forward(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): Promise<Response> {
  const { request, pathname } = rq;
  const { client, clientId } = page;
  if (client === undefined) return text("project-client-refused", 403);
  const identity = await authorIdentity(core, rq);
  if (identity instanceof Response) return identity;
  const body =
    request.method === "POST" &&
    request.headers.get("content-type")?.split(";", 1)[0] === "application/json"
      ? new Uint8Array(await request.arrayBuffer())
      : null;
  const generate = pathname === PROGRAM_GENERATION_PATHS_V1.generate;
  // The client may have ended (its grace, a reset) while the caller or the body was read, or while
  // the route waited for a replay load: authoring already released it, so a reference this route
  // took (a generate, a Helm view) would outlive it. `author.route` crosses with no await after
  // this check.
  const route = async (): Promise<Response> => {
    if (core.clients.get(clientId!) !== client) return text("project-client-refused", 403);
    return core.author.route({
      route: pathname,
      identity,
      clientId: clientId!,
      body,
      ...(generate ? { releases: selectableReleases(core, client) } : {}),
    });
  };
  const mutations = core.options.mutations;
  return mutations !== undefined && changesProject(pathname, body)
    ? mutations.shared(route)
    : route();
}

/**
 * The author routes whose every request changes the project: configuration and dependency
 * commands, Structure and stylesheet writes, program generations, saves, releases and name resets,
 * and the workspace's restore and discard. A generation's `cancel` stops, so it overtakes as a
 * conversation stop does.
 */
const CHANGING_ROUTES: ReadonlySet<string> = new Set([
  CONFIGURATION_COMMANDS_PATH,
  DEPENDENCY_COMMANDS_PATH,
  APPLICATION_PROJECTION_PATHS_V1.write,
  APP_STYLESHEET_PATHS_V1.write,
  PROGRAM_GENERATION_PATHS_V1.generate,
  PROGRAM_GENERATION_PATHS_V1.repair,
  PROGRAM_GENERATION_PATHS_V1.helmRepair,
  PROGRAM_GENERATION_PATHS_V1.retry,
  PROGRAM_GENERATION_PATHS_V1.save,
  PROGRAM_GENERATION_PATHS_V1.release,
  PROGRAM_GENERATION_PATHS_V1.reset,
  PROGRAM_WORKSPACE_PATHS_V1.restore,
  PROGRAM_WORKSPACE_PATHS_V1.discard,
]);

/**
 * Whether an author route request changes what an in-place replay load checks or resets, so it
 * runs shared with the load's exclusive section: a {@link CHANGING_ROUTES} request, a history
 * change (any but `read_history`), a Secrets `set`, and a program question's answer, which resumes
 * the asking run. A body that does not parse is refused by its route and waits for nothing.
 */
function changesProject(pathname: string, body: Uint8Array | null): boolean {
  if (CHANGING_ROUTES.has(pathname) || pathname.startsWith("/__karst/program/questions/"))
    return true;
  if (pathname !== HISTORY_PATHS.commands && pathname !== SECRETS_COMMANDS_PATH) return false;
  let kind: unknown;
  try {
    kind = (JSON.parse(new TextDecoder().decode(body ?? new Uint8Array())) as { kind?: unknown })
      .kind;
  } catch {
    return false;
  }
  return pathname === HISTORY_PATHS.commands ? kind !== "read_history" : kind === "set";
}
