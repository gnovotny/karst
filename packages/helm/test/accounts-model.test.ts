import type { SettingsAuthStatusV1 } from "@karst/chat/settings-protocol";
import { describe, expect, test } from "vitest";
import { ACCOUNT_ROLES, type AccountRoleV1, type AccountsStatusV1 } from "../src/accounts-protocol";
import type { AccountsReply } from "../src/panel/accounts-channel";
import {
  accountRoleLabel,
  accountRoleOption,
  ACCOUNTS_LOADING,
  appRolesAfterToggle,
  copyText,
  dismissInvite,
  inviteStanding,
  inviteUrl,
  authCollectionsText,
  reduceAccountsReply,
  reduceAccountsReread,
  type AccountsPanelState,
} from "../src/panel/accounts-model";

const status = (
  callerRole: AccountRoleV1 = "admin",
  over: Partial<AccountsStatusV1> = {},
): AccountsStatusV1 => ({
  revision: 1,
  outcome: "status",
  callerId: "u1",
  accounts: [
    {
      id: "u1",
      email: "o@example.test",
      name: "",
      role: callerRole,
      roles: [],
      createdAt: 1,
      hasLiveSessions: true,
    },
    {
      id: "u2",
      email: "m@example.test",
      name: "M",
      role: null,
      roles: [],
      createdAt: 2,
      hasLiveSessions: false,
    },
  ],
  invites: [],
  appRoles: ["accountant", "staff"],
  ...over,
});
const served = (value: AccountsStatusV1): AccountsReply => ({ kind: "served", value });
const refused = (code: string): AccountsReply => ({
  kind: "refused",
  diagnostics: [{ code, fault: "user", message: `${code} text` }],
});

const loaded = reduceAccountsReply(ACCOUNTS_LOADING, served(status()));

describe("accounts panel state", () => {
  test("a served status from an admin shows the panel", () => {
    expect(loaded).toEqual({ phase: "ready", status: status(), invite: null, notice: null });
  });

  test("a non-admin's first read shows nothing, whether refused, signed out or unavailable", () => {
    for (const reply of [
      refused("KST_ROLE_REQUIRED"),
      refused("KST_SIGN_IN_REQUIRED"),
      { kind: "unavailable" } as const,
    ])
      expect(reduceAccountsReply(ACCOUNTS_LOADING, reply)).toEqual({ phase: "hidden" });
  });

  test("a first read with no answer or another refusal is an error with a retry, never nothing", () => {
    expect(reduceAccountsReply(ACCOUNTS_LOADING, { kind: "unknown", message: "offline" })).toEqual({
      phase: "failed",
      message: "offline",
    });
    expect(reduceAccountsReply(ACCOUNTS_LOADING, refused("KST_HISTORY_REQUEST_INVALID"))).toEqual({
      phase: "failed",
      message: "KST_HISTORY_REQUEST_INVALID: KST_HISTORY_REQUEST_INVALID text",
    });
    // Retry starts from loading, so a second failure still shows.
    const retried = reduceAccountsReply(ACCOUNTS_LOADING, { kind: "unknown", message: "still" });
    expect(retried).toMatchObject({ phase: "failed", message: "still" });
  });

  test("a store fault on the first read is an error, not an empty list", () => {
    const state = reduceAccountsReply(ACCOUNTS_LOADING, refused("KST_ACCOUNT_STORE_UNAVAILABLE"));
    expect(state).toEqual({
      phase: "failed",
      message: "KST_ACCOUNT_STORE_UNAVAILABLE: KST_ACCOUNT_STORE_UNAVAILABLE text",
    });
    expect(reduceAccountsReply(state, served(status()))).toMatchObject({ phase: "ready" });
  });

  test("a role change takes the reply's state without a refetch", () => {
    const changed = status("admin", {
      accounts: [status().accounts[0]!, { ...status().accounts[1]!, role: "author" }],
    });
    expect(reduceAccountsReply(loaded, served(changed))).toMatchObject({
      phase: "ready",
      status: changed,
      notice: null,
    });
  });

  test("an app role change takes the reply's state, and a refusal keeps the old roles", () => {
    const changed = status("admin", {
      accounts: [status().accounts[0]!, { ...status().accounts[1]!, roles: ["staff"] }],
    });
    const after = reduceAccountsReply(loaded, served(changed));
    expect(after).toMatchObject({ phase: "ready", status: changed });
    expect(reduceAccountsReply(after, refused("KST_HISTORY_REQUEST_INVALID"))).toMatchObject({
      status: changed,
      notice: "KST_HISTORY_REQUEST_INVALID: KST_HISTORY_REQUEST_INVALID text",
    });
  });

  test("the last-admin refusal keeps the old state and shows the code", () => {
    const after = reduceAccountsReply(loaded, refused("KST_LAST_ADMIN_REMOVAL"));
    expect(after).toEqual({
      ...loaded,
      notice: "KST_LAST_ADMIN_REMOVAL: KST_LAST_ADMIN_REMOVAL text",
    });
    expect(reduceAccountsReply(after, served(status()))).toMatchObject({ notice: null });
  });

  test("a store fault during use reads as an error over the old state", () => {
    expect(reduceAccountsReply(loaded, refused("KST_ACCOUNT_STORE_UNAVAILABLE"))).toMatchObject({
      phase: "ready",
      status: status(),
      notice: "KST_ACCOUNT_STORE_UNAVAILABLE: KST_ACCOUNT_STORE_UNAVAILABLE text",
    });
    expect(reduceAccountsReply(loaded, { kind: "unknown", message: "offline" })).toMatchObject({
      phase: "ready",
      notice: "offline",
    });
  });

  test("a created invite's link shows once: the next reply drops it", () => {
    const created = reduceAccountsReply(
      loaded,
      served(status("admin", { createdInvite: { id: "i1", link: "/__karst/auth/invite?t=abc" } })),
    );
    expect(created).toMatchObject({ invite: { id: "i1", link: "/__karst/auth/invite?t=abc" } });
    expect(reduceAccountsReply(created, served(status()))).toMatchObject({ invite: null });
    expect(dismissInvite(created)).toMatchObject({ invite: null });
    // A refusal keeps what is on screen, link included.
    expect(reduceAccountsReply(created, refused("KST_HISTORY_REQUEST_INVALID"))).toMatchObject({
      invite: { id: "i1" },
    });
  });

  test("losing standing during use closes the panel with its code, and lowering one's own role closes it", () => {
    expect(reduceAccountsReply(loaded, refused("KST_ROLE_REQUIRED"))).toEqual({
      phase: "closed",
      message: "KST_ROLE_REQUIRED: KST_ROLE_REQUIRED text",
    });
    expect(reduceAccountsReply(loaded, refused("KST_SIGN_IN_REQUIRED"))).toEqual({
      phase: "closed",
      message: "KST_SIGN_IN_REQUIRED: KST_SIGN_IN_REQUIRED text",
    });
    expect(reduceAccountsReply(loaded, served(status("author")))).toEqual({ phase: "hidden" });
    expect(reduceAccountsReply(loaded, served(status(null)))).toEqual({ phase: "hidden" });
  });

  test("revoking one's own sessions closes the panel, though the role still reads admin", () => {
    const revoked = status("admin", {
      accounts: [{ ...status().accounts[0]!, hasLiveSessions: false }, status().accounts[1]!],
    });
    expect(reduceAccountsReply(loaded, served(revoked))).toMatchObject({ phase: "closed" });
    // Another account's revocation changes nothing about the caller's standing.
    const other = status("admin", {
      accounts: [status().accounts[0]!, { ...status().accounts[1]!, hasLiveSessions: false }],
    });
    expect(reduceAccountsReply(loaded, served(other))).toMatchObject({ phase: "ready" });
  });

  test("a closed panel stays closed", () => {
    const hidden: AccountsPanelState = { phase: "hidden" };
    expect(reduceAccountsReply(hidden, served(status()))).toBe(hidden);
    const closed: AccountsPanelState = { phase: "closed", message: "gone" };
    expect(reduceAccountsReply(closed, served(status()))).toBe(closed);
  });

  test("a read on tab return updates the state and keeps the uncopied link and notice", () => {
    const created = reduceAccountsReply(
      loaded,
      served(status("admin", { createdInvite: { id: "i1", link: "/invite?t=abc" } })),
    );
    const noticed = {
      ...created,
      notice: "KST_LAST_ADMIN_REMOVAL: last admin",
    } as AccountsPanelState;
    const changed = status("admin", {
      accounts: [status().accounts[0]!, { ...status().accounts[1]!, role: "author" }],
    });
    expect(reduceAccountsReread(noticed, served(changed))).toMatchObject({
      status: changed,
      invite: { id: "i1" },
      notice: "KST_LAST_ADMIN_REMOVAL: last admin",
    });
    expect(reduceAccountsReread(noticed, refused("KST_ROLE_REQUIRED"))).toMatchObject({
      phase: "closed",
    });
    expect(reduceAccountsReread(noticed, { kind: "unknown", message: "offline" })).toMatchObject({
      invite: { id: "i1" },
      notice: "offline",
    });
  });
});

describe("copying an invite link", () => {
  test("rejects with no clipboard and when the write throws, so the page can say so", async () => {
    await expect(copyText(undefined, "link")).rejects.toThrow("no clipboard");
    const throwing = {
      writeText: () => {
        throw new Error("denied");
      },
    };
    await expect(copyText(throwing, "link")).rejects.toThrow("denied");
    await expect(copyText({ writeText: async () => undefined }, "link")).resolves.toBeUndefined();
  });
});

describe("app role toggles", () => {
  const appRoles = ["accountant", "staff", "auditor"];

  test("sends the whole list, in the configuration's order, whichever box changed", () => {
    expect(appRolesAfterToggle(appRoles, [], "staff", true)).toEqual(["staff"]);
    expect(appRolesAfterToggle(appRoles, ["auditor"], "accountant", true)).toEqual([
      "accountant",
      "auditor",
    ]);
    expect(appRolesAfterToggle(appRoles, ["accountant", "staff"], "accountant", false)).toEqual([
      "staff",
    ]);
  });

  test("never sends a held role the configuration no longer lists", () => {
    expect(appRolesAfterToggle(appRoles, ["removed", "staff"], "auditor", true)).toEqual([
      "staff",
      "auditor",
    ]);
  });
});

describe("invite helpers", () => {
  test("a link resolves against the page origin", () => {
    expect(inviteUrl("/__karst/auth/invite?t=abc", "https://app.example.test")).toBe(
      "https://app.example.test/__karst/auth/invite?t=abc",
    );
  });

  test("each role has a select option with a distinct key, and no role has a label", () => {
    for (const role of ACCOUNT_ROLES) expect(accountRoleOption(role).role).toBe(role);
    expect(ACCOUNT_ROLES.map((role) => accountRoleOption(role).key)).toEqual([
      "none",
      "author",
      "admin",
    ]);
    expect(ACCOUNT_ROLES.map(accountRoleLabel)).toEqual(["no role", "author", "admin"]);
  });

  test("an invite is used, expired or open", () => {
    const invite = {
      id: "i",
      email: null,
      role: null,
      createdAt: 0,
      expiresAt: 100,
      usedAt: null,
    } as const;
    expect(inviteStanding(invite, 50)).toBe("open");
    expect(inviteStanding(invite, 100)).toBe("expired");
    expect(inviteStanding({ ...invite, usedAt: 10 }, 50)).toBe("used");
  });
});

describe("authCollectionsText", () => {
  const auth = (collections: SettingsAuthStatusV1["collections"], omitted?: number) => ({
    lines: [],
    collections,
    ...(omitted === undefined ? {} : { omitted }),
  });

  test("names no-rule collections and counts the ruled ones", () => {
    expect(authCollectionsText(auth({ open: ["notes", "tags"], ruled: 0 }))).toBe(
      "No access rule, so open to every caller: notes, tags. None declares access.",
    );
    expect(authCollectionsText(auth({ open: ["notes"], ruled: 2 }, 3))).toBe(
      "No access rule, so open to every caller: notes, and 3 more. 2 declare access.",
    );
  });

  test("says every collection declares access, and none exists, and unread", () => {
    expect(authCollectionsText(auth({ open: [], ruled: 3 }))).toBe(
      "Every collection declares access (3).",
    );
    expect(authCollectionsText(auth({ open: [], ruled: 0 }))).toBe("No collections yet.");
    expect(authCollectionsText(auth(null))).toBe("Collections could not be read.");
  });
});
