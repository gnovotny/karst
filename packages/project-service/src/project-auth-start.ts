// What `karst start` opens when auth is enabled: the `.env` credentials, the auth module and the
// admin link. Runs before the browser port listens, so a refusal here means the port never did.
// Only an auth-enabled start calls this; `project-auth-module.ts` is the one edge into the auth packages, and
// the signer's module and the route table load by their own dynamic imports below.
import type {
  MailConfiguration,
  OidcProvider,
  PooledAccountDatabase,
  ProjectAuth,
} from "@karst/auth";
import type { UserAssertionKey, UserAssertionSigner } from "@karst/app-host/user-assertion";
import { collectionAccessUnlistedRolesV1, type EntityStatement } from "@karst/nf-core";
import {
  authMailForConfiguration,
  authOidcForConfiguration,
  authRolesForConfiguration,
  authSignupForConfiguration,
  type KarstConfiguration,
} from "./definition.js";
import { errorDetail } from "@karst/authoring-surface/project-diagnostic";
import {
  projectAuthCredentialMissing,
  projectAuthStartRefused,
  type ProjectAuthStartFaultReason,
} from "./diagnostics.js";
import { PROJECT_LOOPBACK_HOST } from "./project-endpoints.js";
import { readProjectEnvironment } from "./project-env.js";
import { loadProjectAuthModule, type ProjectAuthModule } from "./project-auth-module.js";

const SMTP_USER = "KARST_AUTH_SMTP_USER";
const SMTP_PASSWORD = "KARST_AUTH_SMTP_PASSWORD";

/** The `.env` name of one provider's client secret. */
export function oidcClientSecretName(providerId: string): string {
  return `KARST_AUTH_OIDC_${providerId.toUpperCase().replaceAll("-", "_")}_CLIENT_SECRET`;
}

export interface ProjectAuthStartInput {
  readonly configuration: KarstConfiguration;
  readonly stateDirectory: string;
  /** The profile's `.env`, as the launch reads it. */
  readonly environmentPath: string;
  readonly advertisedOrigin?: string;
  /** `--host`; omitted binds loopback. */
  readonly bindHost?: string;
  readonly browserPort: number;
  /** The operator's terminal; never the activity log or a file. */
  readonly writeTerminal: (line: string) => void;
  /** The browser profile's account database; absent, the store's files under `stateDirectory`. */
  readonly openDatabase?: () => Promise<PooledAccountDatabase>;
  /** Test seam; production loads through the seam. */
  readonly loadModule?: () => Promise<ProjectAuthModule>;
}

/** The most collection names Helm's settings carry; the terminal line names fewer and stays one readable line. */
const SETTINGS_COLLECTIONS_MAX = 200;
const TERMINAL_COLLECTIONS_MAX = 20;

/** The accepted project's collections, by whether they declare `access`. */
export interface AcceptedCollectionListing {
  /** The collections with no `access`, sorted: rules do not bind them. */
  readonly open: readonly string[];
  /** How many collections declare `access`. */
  readonly ruled: number;
}

/** The listing of an accepted project's entities. */
export function acceptedCollectionListing(
  entities: readonly EntityStatement[],
): AcceptedCollectionListing {
  const open = entities
    .filter((entity) => entity.access === undefined)
    .map((entity) => entity.name)
    .sort();
  return Object.freeze({ open: Object.freeze(open), ruled: entities.length - open.length });
}

/** What auth does and does not cover in this build. */
export interface ProjectAuthStatement {
  /** Fixed text naming no collection, so its length never depends on the project. */
  readonly lines: readonly string[];
  /**
   * The accepted project's collections: the first {@link SETTINGS_COLLECTIONS_MAX} with no `access`, and how
   * many declare it; null when they could not be read.
   */
  readonly collections: AcceptedCollectionListing | null;
  /** How many no-`access` collections `collections.open` leaves out. */
  readonly omitted?: number;
}

const AUTH_GATES = "auth: gates Studio, chats and control routes by role";
const ACCESS_RULES =
  "access rules: bind application paths on the collections that declare access; a collection with no access stays open to every caller, signed out included";

export function projectAuthStatement(
  collections: AcceptedCollectionListing | null,
): ProjectAuthStatement {
  const omitted =
    collections === null ? 0 : Math.max(0, collections.open.length - SETTINGS_COLLECTIONS_MAX);
  return Object.freeze({
    lines: Object.freeze([AUTH_GATES, ACCESS_RULES]),
    collections:
      collections === null
        ? null
        : Object.freeze({
            open: Object.freeze(collections.open.slice(0, SETTINGS_COLLECTIONS_MAX)),
            ruled: collections.ruled,
          }),
    ...(omitted === 0 ? {} : { omitted }),
  });
}

/**
 * The roles an accepted rule names that `auth.roles` no longer lists, each with where the first such
 * rule is. A start does not refuse them: nobody holds such a role, so the rule admits no one.
 */
export function acceptedRulesUnheldRoles(
  entities: readonly EntityStatement[],
  declaredRoles: readonly string[],
): readonly string[] {
  const named = new Map<string, string>();
  for (const entity of entities) {
    for (const { role, path } of collectionAccessUnlistedRolesV1(entity, declaredRoles)) {
      if (!named.has(role)) named.set(role, `${role} (${entity.name}.access.${path})`);
    }
  }
  return Object.freeze([...named.values()].sort());
}

/**
 * The lines `karst start` prints: the statement's, with the collections named on the access rules line,
 * and a last line for the roles {@link acceptedRulesUnheldRoles} found. Read at start; Helm's settings read
 * the accepted state each time they are asked.
 */
export function projectAuthStartupLines(
  collections: AcceptedCollectionListing | null,
  unheldRoles: readonly string[] = [],
): readonly string[] {
  let named: string;
  if (collections === null) named = "collections could not be read";
  else if (collections.open.length === 0 && collections.ruled === 0) named = "no collections";
  else if (collections.open.length === 0)
    named = `every collection declares access (${String(collections.ruled)})`;
  else {
    const more = collections.open.length - TERMINAL_COLLECTIONS_MAX;
    named = `no access: ${collections.open.slice(0, TERMINAL_COLLECTIONS_MAX).join(", ")}${
      more > 0 ? `, and ${String(more)} more` : ""
    }; ${collections.ruled === 0 ? "none declares access" : `${String(collections.ruled)} declare access`}`;
  }
  return Object.freeze([
    AUTH_GATES,
    `${ACCESS_RULES}; ${named}`,
    ...(unheldRoles.length === 0
      ? []
      : [
          `access rules: nobody holds these roles, so their rules admit no one until auth.roles lists them: ${unheldRoles.join(", ")}`,
        ]),
  ]);
}

export interface StartedProjectAuth {
  readonly auth: ProjectAuth;
  /** A fresh admin link while no admin exists, which invalidated the last. Only `start` prints it. */
  readonly adminLink: string | null;
}

/** An empty value counts as not set. */
function environmentValue(
  environment: Readonly<Record<string, string>>,
  name: string,
): string | undefined {
  return Object.hasOwn(environment, name) && environment[name] !== ""
    ? environment[name]
    : undefined;
}

function resolveMail(
  configuration: KarstConfiguration,
  environment: Readonly<Record<string, string>>,
  environmentPath: string,
): MailConfiguration | undefined {
  const mail = authMailForConfiguration(configuration);
  if (mail === undefined || mail === "console") return mail;
  const user = environmentValue(environment, SMTP_USER);
  const password = environmentValue(environment, SMTP_PASSWORD);
  if (user === undefined && password === undefined) return mail;
  if (user === undefined || password === undefined) {
    const [missing, set] =
      user === undefined ? [SMTP_USER, SMTP_PASSWORD] : [SMTP_PASSWORD, SMTP_USER];
    throw projectAuthCredentialMissing(
      environmentPath,
      missing,
      `${set} is, and SMTP credentials are set as a pair`,
    );
  }
  return { ...mail, user, password };
}

function resolveOidc(
  configuration: KarstConfiguration,
  environment: Readonly<Record<string, string>>,
  environmentPath: string,
): readonly OidcProvider[] {
  return authOidcForConfiguration(configuration).map((provider) => {
    const name = oidcClientSecretName(provider.id);
    const clientSecret = environmentValue(environment, name);
    if (clientSecret === undefined) {
      throw projectAuthCredentialMissing(
        environmentPath,
        name,
        `auth.oidc configures the provider ${JSON.stringify(provider.id)}`,
      );
    }
    return { ...provider, clientSecret };
  });
}

/** The advertised origin, a `--host` address a browser can open, or loopback. */
function adminLinkOrigin(input: ProjectAuthStartInput): string {
  if (input.advertisedOrigin !== undefined) return input.advertisedOrigin;
  const host =
    input.bindHost === undefined || input.bindHost === "0.0.0.0"
      ? PROJECT_LOOPBACK_HOST
      : input.bindHost;
  return `http://${host}:${String(input.browserPort)}`;
}

async function loadUserAssertionModule(): Promise<typeof import("@karst/app-host/user-assertion")> {
  try {
    return await import("@karst/app-host/user-assertion");
  } catch (error) {
    throw projectAuthStartRefused(
      "load-failed",
      `The auth module did not load, so the project service did not start: ${errorDetail(error)}`,
      error,
    );
  }
}

/**
 * The assertion key of this opening of the service, generated by authoring. Separate from
 * {@link startProjectAuth} and earlier in start, because the lifecycle that launches the host child
 * takes the public half, and it needs no store. Serving receives it as data.
 */
export async function createProjectUserAssertionKey(
  projectInstanceId: string,
): Promise<UserAssertionKey> {
  return (await loadUserAssertionModule()).createUserAssertionKey(projectInstanceId);
}

/** A side's own signer over the opening's key; authoring and serving each build one. */
export async function projectUserAssertionSigner(
  key: UserAssertionKey,
): Promise<UserAssertionSigner> {
  return (await loadUserAssertionModule()).userAssertionSignerFromKey(key);
}

/** The gate's route table, which an auth-disabled service neither loads nor consults. */
export async function loadProjectRouteGate(): Promise<typeof import("./project-route-gate.js")> {
  try {
    return await import("./project-route-gate.js");
  } catch (error) {
    throw projectAuthStartRefused(
      "load-failed",
      `The route gate did not load, so the project service did not start: ${errorDetail(error)}`,
      error,
    );
  }
}

export async function startProjectAuth(input: ProjectAuthStartInput): Promise<StartedProjectAuth> {
  const { configuration, environmentPath } = input;
  const environment = await readProjectEnvironment(environmentPath);
  const mail = resolveMail(configuration, environment, environmentPath);
  const oidc = resolveOidc(configuration, environment, environmentPath);
  let authModule: ProjectAuthModule;
  try {
    authModule = await (input.loadModule ?? loadProjectAuthModule)();
  } catch (error) {
    throw projectAuthStartRefused(
      "load-failed",
      `The auth module did not load, so the project service did not start: ${errorDetail(error)}`,
      error,
    );
  }
  let auth: ProjectAuth;
  let database: PooledAccountDatabase | undefined;
  try {
    database = await input.openDatabase?.();
    auth = await authModule.openProjectAuth({
      stateDirectory: input.stateDirectory,
      ...(database === undefined ? {} : { database }),
      signup: authSignupForConfiguration(configuration),
      appRoles: authRolesForConfiguration(configuration),
      writeTerminal: input.writeTerminal,
      ...(input.advertisedOrigin === undefined ? {} : { advertisedOrigin: input.advertisedOrigin }),
      ...(mail === undefined ? {} : { mail }),
      ...(oidc.length === 0 ? {} : { oidc }),
    });
  } catch (error) {
    // Its lock goes with it; closing a closed store does nothing.
    database?.database.close();
    if (error instanceof authModule.AccountStoreRefusal) {
      // Every account store reason is an auth start reason, or this does not compile.
      const reason: ProjectAuthStartFaultReason = error.repair.params.reason;
      throw projectAuthStartRefused(reason, error.message, error);
    }
    throw projectAuthStartRefused(
      "open-failed",
      `Auth did not open over ${input.stateDirectory}: ${errorDetail(error)}`,
      error,
    );
  }
  try {
    const path = await auth.issueAdminLink();
    return Object.freeze({
      auth,
      adminLink: path === null ? null : `${adminLinkOrigin(input)}${path}`,
    });
  } catch (error) {
    auth.close();
    throw projectAuthStartRefused(
      "store-fault",
      `The account store at ${input.stateDirectory} did not take a new admin link: ${errorDetail(error)}`,
      error,
    );
  }
}
