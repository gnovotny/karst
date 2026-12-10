// The accounts protocol's own bounds and shapes; the route's use of them is in
// `packages/project-service/test/project-accounts-routes.test.ts`.
import { describe, expect, it } from "vitest";

import {
  ACCOUNTS_ID_MAX_LENGTH,
  INVITE_LIFETIME_MAX_HOURS,
  parseAccountsCommandV1,
  parseAccountsReplyV1,
} from "../src/accounts-protocol.js";

const ACCOUNT = {
  id: "u1",
  email: "a@example.test",
  name: "",
  role: null,
  roles: ["staff"],
  createdAt: 1,
  hasLiveSessions: false,
};
const INVITE = {
  id: "i1",
  email: null,
  role: "admin",
  createdAt: 1,
  expiresAt: 2,
  usedAt: null,
};
const STATUS = {
  revision: 1,
  outcome: "status",
  callerId: "u1",
  accounts: [ACCOUNT],
  invites: [INVITE],
  appRoles: ["accountant", "staff"],
};

describe("parseAccountsCommandV1", () => {
  it.each([
    [{ kind: "status" }],
    [{ kind: "set-role", userId: "u1", role: "admin" }],
    [{ kind: "set-role", userId: "u1", role: null }],
    [{ kind: "set-app-roles", userId: "u1", roles: [] }],
    [{ kind: "set-app-roles", userId: "u1", roles: ["accountant", "staff"] }],
    [{ kind: "create-invite", role: null }],
    [{ kind: "create-invite", role: "author", email: "a@b", expiresInHours: 1 }],
    [{ kind: "create-invite", role: "admin", expiresInHours: INVITE_LIFETIME_MAX_HOURS }],
    [{ kind: "revoke-invite", inviteId: "i1" }],
    [{ kind: "revoke-sessions", userId: "u1" }],
  ])("admits %j", (command) => {
    expect(parseAccountsCommandV1(command)).toEqual(command);
  });

  it.each([
    [null],
    [[]],
    [{ kind: "list" }],
    [{ kind: "status", userId: "u1" }],
    [{ kind: "set-role", userId: "u1" }],
    [{ kind: "set-role", userId: "u1", role: "owner" }],
    [{ kind: "set-role", userId: "u1", role: "member" }],
    [{ kind: "set-role", userId: "", role: null }],
    [{ kind: "set-role", userId: "u".repeat(ACCOUNTS_ID_MAX_LENGTH + 1), role: null }],
    [{ kind: "set-app-roles", userId: "u1" }],
    [{ kind: "set-app-roles", userId: "u1", roles: "staff" }],
    [{ kind: "set-app-roles", userId: "u1", roles: [""] }],
    [{ kind: "set-app-roles", userId: "u1", roles: [1] }],
    [{ kind: "set-app-roles", userId: "u1", roles: ["staff", "staff"] }],
    [{ kind: "set-app-roles", userId: "u1", roles: ["r".repeat(65)] }],
    [{ kind: "set-app-roles", userId: "u1", roles: Array.from({ length: 65 }, (_, n) => `r${n}`) }],
    [{ kind: "set-app-roles", userId: "", roles: [] }],
    [{ kind: "create-invite" }],
    [{ kind: "create-invite", role: null, email: "" }],
    [{ kind: "create-invite", role: null, email: "no-at-sign" }],
    [{ kind: "create-invite", role: null, email: "a b@c" }],
    [{ kind: "create-invite", role: null, email: "a@b\n" }],
    [{ kind: "create-invite", role: null, email: `${"a".repeat(320)}@b` }],
    [{ kind: "create-invite", role: null, email: null }],
    [{ kind: "create-invite", role: null, expiresInHours: 0 }],
    [{ kind: "create-invite", role: null, expiresInHours: -1 }],
    [{ kind: "create-invite", role: null, expiresInHours: 1.5 }],
    [{ kind: "create-invite", role: null, expiresInHours: INVITE_LIFETIME_MAX_HOURS + 1 }],
    [{ kind: "create-invite", role: null, token: "chosen" }],
    [{ kind: "revoke-invite" }],
    [{ kind: "revoke-sessions", userId: 7 }],
  ])("refuses %j", (command) => {
    expect(() => parseAccountsCommandV1(command)).toThrow(TypeError);
  });
});

describe("parseAccountsReplyV1", () => {
  it("admits a status, with a created invite's link, and a coded refusal", () => {
    expect(parseAccountsReplyV1(STATUS)).toEqual(STATUS);
    const created = { ...STATUS, createdInvite: { id: "i1", link: "/__karst/sign-in?invite=t" } };
    expect(parseAccountsReplyV1(created)).toEqual(created);
    const refused = {
      revision: 1,
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_LAST_ADMIN_REMOVAL",
          fault: "user",
          message: "m",
          repair: { id: "request-platform-role", params: { role: "admin" } },
        },
      ],
    };
    expect(parseAccountsReplyV1(refused)).toEqual(refused);
  });

  it.each([
    ["an account carrying a token", { ...STATUS, accounts: [{ ...ACCOUNT, token: "t" }] }],
    ["an account with no roles", { ...STATUS, accounts: [{ ...ACCOUNT, roles: undefined }] }],
    ["a status with no appRoles", { ...STATUS, appRoles: undefined }],
    ["an invite carrying a hash", { ...STATUS, invites: [{ ...INVITE, tokenHash: "h" }] }],
    ["an unknown role", { ...STATUS, accounts: [{ ...ACCOUNT, role: "member" }] }],
    ["a created time that is no time", { ...STATUS, invites: [{ ...INVITE, createdAt: "1" }] }],
    ["a status with no caller", { ...STATUS, callerId: undefined }],
    ["another revision", { ...STATUS, revision: 2 }],
    ["a refusal with no diagnostic", { revision: 1, outcome: "refused", diagnostics: [] }],
    ["a gate's flat body", { code: "KST_ROLE_REQUIRED", fault: "user", message: "m" }],
  ])("refuses %s", (_name, reply) => {
    expect(() => parseAccountsReplyV1(reply)).toThrow(TypeError);
  });
});
