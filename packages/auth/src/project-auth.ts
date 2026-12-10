// One project's auth instance. This module and what it imports load only after
// `openProjectAuth` has cleaned the environment, because the library reads it at import.
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import {
  openAccountStore,
  prepareAccountStore,
  projectCookiePrefix,
  type AccountStore,
  type PlatformRole,
} from "./account-store.js";
import {
  answerContradictsStore,
  newAdmission,
  runWithAdmission,
  type RequestAdmission,
} from "./admission.js";
import {
  authRouteNotFoundResponse,
  authRouteTable,
  matchAuthRoute,
  type AuthRoute,
} from "./auth-routes.js";
import { withClientAddress, type AuthClient } from "./client-address.js";
import {
  accountStoreUnavailableResponse,
  admissionRefusalResponse,
  mailDeliveryFailedResponse,
  type AdmissionRefusalCode,
} from "./diagnostics.js";
import { projectAuthOptions } from "./instance-settings.js";
import {
  inviteCookie,
  invitePath,
  inviteTokenHash,
  newInviteToken,
  ADMIN_LINK_LIFETIME_MS,
} from "./invite.js";
import { answerFromLibrary } from "./library-response.js";
import { openMailDelivery, type MailDelivery } from "./login-methods.js";
import { requestTurn } from "./request-turns.js";
import {
  SIGN_IN_PATH,
  SIGN_IN_VIEW_PATH,
  signInMethods,
  signInPageResponse,
  signInView,
  signInViewResponse,
  type SignInView,
} from "./sign-in-page.js";
import { terminalLine } from "./terminal-line.js";
import type {
  AccountsAnswer,
  OnAppRolesChanged,
  OnSessionsEnded,
  ProjectAccounts,
  ProjectAuth,
  ProjectAuthOptions,
  ProjectSessionRead,
  SessionsEnded,
} from "./index.js";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost"]);

type AnswerCode = AdmissionRefusalCode | "KST_ACCOUNT_STORE_UNAVAILABLE" | "KST_LOGIN_MAIL_FAILED";

/** `Set-Cookie` lines removing the library's session cookies, in its attributes. */
function expiredCookieLines(
  cookies: readonly {
    readonly name: string;
    readonly attributes: {
      readonly path?: string;
      readonly sameSite?: string | boolean;
      readonly secure?: boolean;
      readonly httpOnly?: boolean;
    };
  }[],
): readonly string[] {
  return cookies.map(({ name, attributes: { path, sameSite, secure, httpOnly } }) =>
    [
      `${name}=`,
      "Max-Age=0",
      `Path=${path ?? "/"}`,
      ...(typeof sameSite === "string" ? [`SameSite=${sameSite}`] : []),
      ...(httpOnly === true ? ["HttpOnly"] : []),
      ...(secure === true ? ["Secure"] : []),
    ].join("; "),
  );
}

function withCookies(response: Response, lines: readonly string[]): Response {
  for (const line of lines) response.headers.append("set-cookie", line);
  return response;
}

/** The instance over an open store: the seam that lets a test fault the store's connection. */
export async function createProjectAuth(
  store: AccountStore,
  options: ProjectAuthOptions,
): Promise<ProjectAuth> {
  const cookiePrefix = await projectCookiePrefix(store.secret);
  /**
   * Every line this package writes but a mailed code's own, which `login-methods.ts` builds. FILE /
   * COMMENT: an anonymous refused request can write one such line, bounded only by the limiter.
   */
  const writeLine = (line: string) => options.writeTerminal(terminalLine(line));
  const secureCookies = options.advertisedOrigin?.startsWith("https:") ?? false;
  const settings = projectAuthOptions({
    store,
    cookiePrefix,
    signup: options.signup,
    ...(options.mail === undefined ? {} : { mail: options.mail }),
    ...(options.oidc === undefined ? {} : { oidc: options.oidc }),
    ...(options.advertisedOrigin === undefined
      ? {}
      : { advertisedOrigin: options.advertisedOrigin }),
    writeLine,
  });
  // Before construction, whose schema check would otherwise log a mismatch on a first open.
  await prepareAccountStore(store, () => getMigrations(settings));
  const auth = betterAuth(settings);
  // The library starts initialising at construction. Waiting means nothing is left running
  // against the connection when `close` follows.
  const context = await auth.$context;
  await context.checkSchema?.();
  const routes = authRouteTable(options);
  const methods = signInMethods(options.mail, options.oidc ?? []);
  const invites = inviteCookie(cookiePrefix, secureCookies);
  const clearSessionCookies = expiredCookieLines([context.authCookies.sessionToken]);
  const deliverMail: MailDelivery | undefined =
    options.mail === undefined
      ? undefined
      : await openMailDelivery(options.mail, options.writeTerminal);
  const loginCookieNames = [`${cookiePrefix}.`, `__Secure-${cookiePrefix}.`] as const;
  const oidcOrigin =
    options.advertisedOrigin !== undefined && secureCookies
      ? new URL(options.advertisedOrigin).origin
      : undefined;

  /**
   * Providers refuse a plain HTTP redirect off loopback, so KST_OIDC_ORIGIN_INSECURE says why before a browser leaves
   * for one. `hostname` is the served origin's: the caller builds the URL from `Host`. FILE / COMMENT:
   * this is advice, not a boundary. A LAN client can send `Host: localhost`, and what it gets is its
   * own identity with no role, as on any other method.
   */
  const oidcReachable = (url: URL) => LOOPBACK_HOSTS.has(url.hostname) || url.origin === oidcOrigin;

  /**
   * Multi-statement writes to the store. The library opens real transactions on the one connection
   * and holds them across awaits, so a raw `BEGIN` here can throw "within a transaction" and a raw
   * write can join a stranger's transaction. This queues on the library's connection lock instead.
   * The work is synchronous, so nothing else runs between its statements.
   */
  const exclusive = <T>(work: () => T): Promise<T> =>
    context.adapter.transaction(async () => work());

  /** A callback is a browser navigation from the provider, so all it can show is the page. */
  function codedAnswer(route: AuthRoute | undefined, code: AnswerCode): Response {
    if (route?.oidcCallback === true) {
      const redirect = new Response(null, {
        status: 302,
        headers: { location: `${SIGN_IN_PATH}?error=${code}`, "cache-control": "no-store" },
      });
      return code === "KST_INVITE_LINK_INVALID" ? withCookies(redirect, [invites.clear]) : redirect;
    }
    if (code === "KST_ACCOUNT_STORE_UNAVAILABLE") return accountStoreUnavailableResponse();
    if (code === "KST_LOGIN_MAIL_FAILED") return mailDeliveryFailedResponse();
    const refusal = admissionRefusalResponse(code);
    return code === "KST_INVITE_LINK_INVALID" ? withCookies(refusal, [invites.clear]) : refusal;
  }

  /**
   * After the session exists, not at creation, so one transaction's work and the claim settle as one
   * request's answer. Parallel redemptions can all pass the hook, so the claim decides. A loser leaves
   * no account it created and no session.
   */
  async function claimHeldInvite(
    route: AuthRoute,
    admission: RequestAdmission,
    inviteHash: string,
    session: { readonly token: string; readonly userId: string },
    response: Response,
  ): Promise<Response> {
    const { createdUserId } = admission;
    const claimed = await exclusive(() => {
      const won = store.claimInvite({
        tokenHash: inviteHash,
        userId: session.userId,
        now: Date.now(),
      });
      if (!won) {
        // A user another request's claim just admitted is that request's account.
        if (createdUserId !== undefined && !store.isAdmitted(createdUserId)) {
          store.deleteUser(createdUserId);
        } else {
          store.deleteSession(session.token);
        }
      }
      return won;
    });
    if (!claimed)
      return withCookies(codedAnswer(route, "KST_INVITE_LINK_INVALID"), clearSessionCookies);
    return withCookies(await answerFromLibrary(response), [invites.clear]);
  }

  async function settle(
    route: AuthRoute,
    admission: RequestAdmission,
    response: Response,
  ): Promise<Response> {
    if (admission.refusal !== undefined) {
      // A refusal at the session hook can follow this request's own new user.
      const { createdUserId } = admission;
      if (createdUserId !== undefined) await exclusive(() => store.deleteUser(createdUserId));
      return codedAnswer(route, admission.refusal);
    }
    if (response.status >= 500) return codedAnswer(route, "KST_ACCOUNT_STORE_UNAVAILABLE");
    try {
      for (const mail of admission.mail) await deliverMail?.(mail);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      writeLine(`auth mail: delivery failed (${code ?? "unknown"})`);
      return codedAnswer(route, "KST_LOGIN_MAIL_FAILED");
    }
    const { inviteHash, createdSession } = admission;
    if (
      route.signsIn === true &&
      inviteHash !== undefined &&
      createdSession !== undefined &&
      response.status < 400
    ) {
      return claimHeldInvite(route, admission, inviteHash, createdSession, response);
    }
    // Here rather than in a hook: alone it would join a stranger's transaction and vanish with its
    // rollback. A fault answers KST_ACCOUNT_STORE_UNAVAILABLE, and the next sign-in writes the row.
    if (admission.openAdmissionPending && createdSession !== undefined && response.status < 400) {
      await exclusive(() => store.admitUser(createdSession.userId));
    }
    const answer = await answerFromLibrary(response);
    return admission.dropInviteCookie ? withCookies(answer, [invites.clear]) : answer;
  }

  async function handleSignInPage(request: Request, url: URL): Promise<Response> {
    const token = url.searchParams.get("invite");
    url.searchParams.delete("invite");
    if (
      token !== null &&
      store.readValidInvite(await inviteTokenHash(token), Date.now()) !== undefined
    ) {
      return new Response(null, {
        status: 303,
        headers: {
          location: `${url.pathname}${url.search}`,
          "cache-control": "no-store",
          "set-cookie": invites.set(token),
        },
      });
    }
    return signInPageResponse(await readSignInView(request, url), {
      url,
      ...(token === null ? {} : { refusal: "KST_INVITE_LINK_INVALID" as const }),
    });
  }

  /**
   * What the page renders from, and what `sign-in-view` answers, so the two cannot disagree. It reads
   * the invite cookie and the store, never the session.
   */
  async function readSignInView(request: Request, url: URL): Promise<SignInView> {
    const held = invites.read(request.headers.get("cookie"));
    const invite =
      held === undefined
        ? undefined
        : store.readValidInvite(await inviteTokenHash(held), Date.now());
    const adminExists = store.adminExists();
    return signInView({
      methods: oidcReachable(url) ? methods : { ...methods, oidc: [] },
      signup: options.signup,
      adminExists,
      // Before an admin only the admin link admits anyone, so nothing else counts as held.
      inviteHeld: invite !== undefined && (adminExists || invite.role === "admin"),
    });
  }

  /**
   * FILE / COMMENT: chokepoint `onSessionsEnded`. Whatever this route changed is committed, so its
   * answer stands: every next request on any carrier meets the new state, and frames carry no rows.
   */
  async function closeLiveViews(
    what: string,
    ended: SessionsEnded,
    onSessionsEnded: OnSessionsEnded | undefined,
    newRole?: PlatformRole | null,
  ): Promise<void> {
    try {
      await onSessionsEnded?.(ended, newRole);
    } catch (error) {
      writeLine(`auth: ${what}: live views did not close: ${(error as Error).message}`);
    }
  }

  /**
   * One change and the state it answers with are one transaction, so a fault rolls both back and a
   * read after it cannot misreport a success.
   */
  async function accountsAnswer(what: string, work: () => AccountsAnswer): Promise<AccountsAnswer> {
    try {
      return await requestTurn(() => exclusive(work));
    } catch (error) {
      writeLine(`auth error: ${what}: ${(error as Error).message}`);
      return { kind: "fault", response: accountStoreUnavailableResponse() };
    }
  }

  const appRoles = options.appRoles ?? [];
  const configuredRoles = new Set(appRoles);
  const configured = (roles: readonly string[]) =>
    roles.filter((role) => configuredRoles.has(role));

  const accountsState = () => ({
    accounts: store
      .listAccounts(Date.now())
      .map((account) => Object.freeze({ ...account, roles: configured(account.roles) })),
    invites: store.listInvites(),
    appRoles,
  });

  const adminWrite = (
    what: string,
    callerId: string,
    work: () => AccountsAnswer,
  ): Promise<AccountsAnswer> =>
    accountsAnswer(what, () =>
      store.readPlatformRole(callerId) === "admin" ? work() : { kind: "not-admin" },
    );

  /**
   * Per request on the main path, so it stays out of the limiter and writes nothing: `disableRefresh`
   * leaves a due refresh to `get-session`, whose `Set-Cookie` no forwarded answer could carry. That
   * also removes the one branch where the library reads a failed write as "no session" (401). Every
   * remaining store failure, its read or the delete of an expired row, rejects here.
   */
  async function readSession(headers: Headers): Promise<ProjectSessionRead> {
    try {
      const found = await auth.api.getSession({ headers, query: { disableRefresh: true } });
      if (found === null) return null;
      const { platformRole, roles } = store.readHeldRoles(found.user.id);
      return {
        kind: "session",
        userId: found.user.id,
        name: found.user.name,
        email: found.user.email,
        sessionId: found.session.id,
        expiresAt: new Date(found.session.expiresAt).getTime(),
        platformRole,
        roles: Object.freeze(configured(roles)),
      };
    } catch (error) {
      writeLine(`auth error: session read: ${(error as Error).message}`);
      return { kind: "fault", response: accountStoreUnavailableResponse() };
    }
  }

  async function issueAdminLink(): Promise<string | null> {
    const token = newInviteToken();
    const tokenHash = await inviteTokenHash(token);
    const now = Date.now();
    const issued = await exclusive(() =>
      store.replaceAdminInvite({ tokenHash, now, expiresAt: now + ADMIN_LINK_LIFETIME_MS }),
    );
    return issued ? invitePath(SIGN_IN_PATH, token) : null;
  }

  /** One request's answer, and the sessions it ended, which close after its turn. */
  async function answerRequest(
    request: Request,
    url: URL,
    client: AuthClient | undefined,
  ): Promise<{ readonly answer: Response; readonly ended?: SessionsEnded }> {
    if (url.pathname === SIGN_IN_PATH) {
      if (request.method !== "GET") return { answer: authRouteNotFoundResponse() };
      return { answer: await handleSignInPage(request, url) };
    }
    // Not in the route table, which holds the library's routes alone.
    if (url.pathname === SIGN_IN_VIEW_PATH) {
      if (request.method !== "GET") return { answer: authRouteNotFoundResponse() };
      return { answer: signInViewResponse(await readSignInView(request, url)) };
    }
    const route = matchAuthRoute(routes, request.method, url.pathname);
    if (route === undefined) return { answer: authRouteNotFoundResponse() };
    try {
      if (route.startsOidc === true && !oidcReachable(url)) {
        return { answer: admissionRefusalResponse("KST_OIDC_ORIGIN_INSECURE") };
      }
      const invite = invites.read(request.headers.get("cookie"));
      const admission = newAdmission(
        invite === undefined ? undefined : await inviteTokenHash(invite),
      );
      const response = await runWithAdmission(admission, () =>
        auth.handler(withClientAddress(request, client)),
      );
      const { sessionCheck } = admission;
      if (
        sessionCheck !== undefined &&
        answerContradictsStore(store, sessionCheck, response.status)
      ) {
        writeLine(`auth error: ${url.pathname} answered ${response.status} against the store`);
        return { answer: accountStoreUnavailableResponse() };
      }
      const settled = await settle(route, admission, response);
      const { sessionsEnded } = admission;
      return sessionsEnded !== undefined && settled.status < 400
        ? { answer: settled, ended: sessionsEnded }
        : { answer: settled };
    } catch (error) {
      writeLine(`auth error: ${(error as Error).message}`);
      return { answer: codedAnswer(route, "KST_ACCOUNT_STORE_UNAVAILABLE") };
    }
  }

  const projectAuth: ProjectAuth = {
    async handle(request, client, onSessionsEnded) {
      const url = new URL(request.url);
      try {
        const answered = await requestTurn(() => answerRequest(request, url, client));
        // Outside the turn: closing a live view may read a session.
        if (answered.ended !== undefined) {
          await closeLiveViews(url.pathname, answered.ended, onSessionsEnded);
        }
        return answered.answer;
      } catch (error) {
        writeLine(`auth error: ${(error as Error).message}`);
        return codedAnswer(undefined, "KST_ACCOUNT_STORE_UNAVAILABLE");
      }
    },
    readSession: (headers) => requestTurn(() => readSession(headers)),
    isLoginCookie: (name) => loginCookieNames.some((prefix) => name.startsWith(prefix)),
    issueAdminLink: () => requestTurn(issueAdminLink),
    accounts: Object.freeze<ProjectAccounts>({
      read: () => accountsAnswer("accounts read", () => ({ kind: "done", state: accountsState() })),
      async setRole(callerId, userId, role, onSessionsEnded) {
        let changed = false;
        const answer = await adminWrite("role change", callerId, () => {
          const change = store.setPlatformRole(userId, role);
          if (change === "last-admin" || change === "no-account") return { kind: change };
          changed = change === "changed";
          return { kind: "done", state: accountsState() };
        });
        if (changed && answer.kind === "done") {
          await closeLiveViews("role change", { userId, sessions: "all" }, onSessionsEnded, role);
        }
        return answer;
      },
      async setAppRoles(callerId, userId, roles, onAppRolesChanged?: OnAppRolesChanged) {
        if (!roles.every((role) => configuredRoles.has(role))) {
          return adminWrite("app roles", callerId, () => ({ kind: "unknown-role" }));
        }
        let changed = false;
        const answer = await adminWrite("app roles", callerId, () => {
          const change = store.setUserRoles(userId, roles, configured);
          if (change === "no-account") return { kind: change };
          changed = change === "changed";
          return { kind: "done", state: accountsState() };
        });
        if (changed && answer.kind === "done") {
          try {
            await onAppRolesChanged?.(userId);
          } catch (error) {
            writeLine(`auth: app roles: query bindings did not close: ${(error as Error).message}`);
          }
        }
        return answer;
      },
      async createInvite(callerId, { email, role, lifetimeMs }) {
        const token = newInviteToken();
        const tokenHash = await inviteTokenHash(token);
        const id = globalThis.crypto.randomUUID();
        return adminWrite("invite", callerId, () => {
          const now = Date.now();
          store.createInvite({ id, tokenHash, email, role, now, expiresAt: now + lifetimeMs });
          return {
            kind: "done",
            state: accountsState(),
            createdInvite: { id, link: invitePath(SIGN_IN_PATH, token) },
          };
        });
      },
      revokeInvite: (callerId, id) =>
        adminWrite("invite revocation", callerId, () => {
          store.deleteInvite(id);
          return { kind: "done", state: accountsState() };
        }),
      async revokeSessions(callerId, userId, onSessionsEnded) {
        const answer = await adminWrite("session revocation", callerId, () => {
          store.deleteSessionsOfUser(userId);
          return { kind: "done", state: accountsState() };
        });
        if (answer.kind === "done") {
          await closeLiveViews("session revocation", { userId, sessions: "all" }, onSessionsEnded);
        }
        return answer;
      },
    }),
    close() {
      store.close();
    },
  };
  return Object.freeze(projectAuth);
}

/** Opens the store and the instance, or refuses with KST_ACCOUNT_STORE_UNAVAILABLE leaving nothing open. */
export async function openProjectAuthInstance(options: ProjectAuthOptions): Promise<ProjectAuth> {
  const store = openAccountStore(options.stateDirectory, options.database);
  try {
    return await createProjectAuth(store, options);
  } catch (error) {
    store.close();
    throw error;
  }
}
