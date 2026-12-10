/**
 * `POST /__karst/accounts/commands`: an admin's operations on accounts and invites, through the
 * protocol Helm's panel reads. Loaded only with auth enabled, through the gate's module. The gate
 * has held the route for an admin by now, and each write checks that again in its own transaction.
 */
import type {
  AccountsAnswer,
  OnAppRolesChanged,
  OnSessionsEnded,
  ProjectAccounts,
} from "@karst/auth";
import {
  ACCOUNTS_COMMAND_MAX_BYTES,
  ACCOUNTS_COMMANDS_PATH,
  INVITE_LIFETIME_DEFAULT_HOURS,
  parseAccountsCommandV1,
  type AccountsCommandV1,
  type AccountsDiagnosticV1,
  type AccountsRefusalV1,
  type AccountsStatusV1,
} from "@karst/helm/accounts-protocol";

import { HistoryRequestError } from "./project-history-diagnostics.js";

const HOUR_MS = 60 * 60 * 1000;

/** No reply is cacheable: one carries a live invite link once. */
function reply(body: AccountsStatusV1 | AccountsRefusalV1, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

const refused = (diagnostic: AccountsDiagnosticV1, status: number): Response =>
  reply({ revision: 1, outcome: "refused", diagnostics: [diagnostic] }, status);

function requestRefused(reason: "request-shape" | "bound", message: string, status: number) {
  const { code, fault, repair } = new HistoryRequestError(reason, message);
  return refused({ code, fault, message, repair }, status);
}

const LAST_ADMIN: AccountsDiagnosticV1 = Object.freeze({
  code: "KST_LAST_ADMIN_REMOVAL",
  fault: "user",
  message: "This would leave the project with no admin. Make another account an admin first.",
  repair: Object.freeze({
    id: "request-platform-role",
    params: Object.freeze({ role: "admin" }),
  }),
});

const NOT_ADMIN: AccountsDiagnosticV1 = Object.freeze({
  code: "KST_ROLE_REQUIRED",
  fault: "user",
  message: "This route needs the admin role.",
  repair: Object.freeze({
    id: "request-platform-role",
    params: Object.freeze({ role: "admin" }),
  }),
});

async function answered(answer: AccountsAnswer, callerId: string): Promise<Response> {
  switch (answer.kind) {
    case "done":
      return reply({
        revision: 1,
        outcome: "status",
        callerId,
        accounts: answer.state.accounts,
        invites: answer.state.invites,
        appRoles: answer.state.appRoles,
        ...(answer.createdInvite === undefined ? {} : { createdInvite: answer.createdInvite }),
      });
    case "not-admin":
      return refused(NOT_ADMIN, 403);
    case "last-admin":
      return refused(LAST_ADMIN, 409);
    case "no-account":
      return requestRefused("request-shape", "No account has this id.", 409);
    case "unknown-role":
      return requestRefused("request-shape", "A role is not listed in auth.roles.", 409);
    case "fault":
      return refused(
        (await answer.response.json()) as AccountsDiagnosticV1,
        answer.response.status,
      );
  }
}

function run(
  accounts: ProjectAccounts,
  command: AccountsCommandV1,
  callerId: string,
  onSessionsEnded: OnSessionsEnded,
  onAppRolesChanged: OnAppRolesChanged,
): Promise<AccountsAnswer> {
  switch (command.kind) {
    case "status":
      return accounts.read();
    case "set-role":
      return accounts.setRole(callerId, command.userId, command.role, onSessionsEnded);
    case "set-app-roles":
      return accounts.setAppRoles(callerId, command.userId, command.roles, onAppRolesChanged);
    case "create-invite":
      return accounts.createInvite(callerId, {
        email: command.email ?? null,
        role: command.role,
        lifetimeMs: (command.expiresInHours ?? INVITE_LIFETIME_DEFAULT_HOURS) * HOUR_MS,
      });
    case "revoke-invite":
      return accounts.revokeInvite(callerId, command.inviteId);
    case "revoke-sessions":
      return accounts.revokeSessions(callerId, command.userId, onSessionsEnded);
  }
}

/** What the gateway dispatches to once the gate has admitted the caller. */
export interface ProjectAccountsRoute {
  readonly path: string;
  handle(
    request: Request,
    callerId: string,
    onSessionsEnded: OnSessionsEnded,
    onAppRolesChanged: OnAppRolesChanged,
  ): Promise<Response>;
}

export function projectAccountsRoute(accounts: ProjectAccounts): ProjectAccountsRoute {
  return Object.freeze({
    path: ACCOUNTS_COMMANDS_PATH,
    async handle(
      request: Request,
      callerId: string,
      onSessionsEnded: OnSessionsEnded,
      onAppRolesChanged: OnAppRolesChanged,
    ) {
      if (
        request.method !== "POST" ||
        request.headers.get("content-type")?.split(";", 1)[0] !== "application/json"
      ) {
        return requestRefused("request-shape", "Accounts commands require POST JSON.", 415);
      }
      let command: AccountsCommandV1;
      try {
        const bytes = new Uint8Array(await request.arrayBuffer());
        if (bytes.byteLength > ACCOUNTS_COMMAND_MAX_BYTES) {
          return requestRefused("bound", "Accounts command is too large.", 413);
        }
        command = parseAccountsCommandV1(
          JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown,
        );
      } catch {
        return requestRefused("request-shape", "Accounts command has an invalid shape.", 400);
      }
      return answered(
        await run(accounts, command, callerId, onSessionsEnded, onAppRolesChanged),
        callerId,
      );
    },
  });
}
