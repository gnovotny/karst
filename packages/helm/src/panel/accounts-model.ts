/**
 * The Accounts section's state: what a reply does to it. Pure, so the rules below (who sees the
 * section, what a refusal keeps, when a created invite's link goes) hold without a DOM.
 */
import {
  ACCOUNT_ROLES,
  type AccountRoleV1,
  type AccountsDiagnosticV1,
  type AccountsStatusV1,
  type InviteV1,
} from "../accounts-protocol";
import type { SettingsAuthStatusV1 } from "@karst/chat/settings-protocol";
import type { AccountsReply } from "./accounts-channel";

export type AccountsPanelState =
  /** The first read is out. Nothing shows. */
  | { readonly phase: "loading" }
  /** Not an admin, signed out, no route, or lowered their own role. Nothing shows, and no reply reopens it. */
  | { readonly phase: "hidden" }
  /** The caller lost their standing during use. One line says why, and no reply reopens it. */
  | { readonly phase: "closed"; readonly message: string }
  /** The first read met a fault or no answer: an error with a retry, never an empty list. */
  | { readonly phase: "failed"; readonly message: string }
  | {
      readonly phase: "ready";
      readonly status: AccountsStatusV1;
      /** The link of the invite just created, in memory only; the next reply drops it. */
      readonly invite: { readonly id: string; readonly link: string } | null;
      /** The last refused or unknown command's text, shown with the old state. */
      readonly notice: string | null;
    };

export const ACCOUNTS_LOADING: AccountsPanelState = Object.freeze({ phase: "loading" });
const HIDDEN: AccountsPanelState = Object.freeze({ phase: "hidden" });

/** Signed out and below admin: the caller has no standing with this route. */
const CLOSING_CODES: readonly string[] = ["KST_SIGN_IN_REQUIRED", "KST_ROLE_REQUIRED"];
const SESSIONS_ENDED = "Your sessions have ended, so Accounts has closed. Sign in again to use it.";

const diagnosticsText = (diagnostics: readonly AccountsDiagnosticV1[]): string =>
  diagnostics.map((item) => `${item.code}: ${item.message}`).join("; ");

export function reduceAccountsReply(
  state: AccountsPanelState,
  reply: AccountsReply,
): AccountsPanelState {
  if (state.phase === "hidden" || state.phase === "closed") return state;
  if (reply.kind === "refused" && reply.diagnostics.some((d) => CLOSING_CODES.includes(d.code))) {
    // Before anything showed, this only means the caller is not an admin.
    return state.phase === "ready"
      ? { phase: "closed", message: diagnosticsText(reply.diagnostics) }
      : HIDDEN;
  }
  if (reply.kind === "served") {
    const caller = reply.value.accounts.find((account) => account.id === reply.value.callerId);
    if (caller !== undefined && caller.role !== "admin") return HIDDEN;
    // A reply to revoking one's own sessions: the role stands, but the next request is signed out.
    if (caller?.hasLiveSessions === false) return { phase: "closed", message: SESSIONS_ENDED };
    return {
      phase: "ready",
      status: reply.value,
      invite: reply.value.createdInvite ?? null,
      notice: null,
    };
  }
  if (state.phase === "ready") {
    return {
      ...state,
      notice:
        reply.kind === "refused"
          ? diagnosticsText(reply.diagnostics)
          : reply.kind === "unknown"
            ? reply.message
            : "The accounts service is not available.",
    };
  }
  if (reply.kind === "unavailable") return HIDDEN;
  return {
    phase: "failed",
    message: reply.kind === "refused" ? diagnosticsText(reply.diagnostics) : reply.message,
  };
}

/**
 * A read the admin did not ask for, on returning to the tab. It brings the state up to date without
 * dropping what is on screen, because the admin may have left to paste the link.
 */
export function reduceAccountsReread(
  state: AccountsPanelState,
  reply: AccountsReply,
): AccountsPanelState {
  const next = reduceAccountsReply(state, reply);
  return state.phase === "ready" && next.phase === "ready" && reply.kind === "served"
    ? { ...next, invite: state.invite, notice: state.notice }
    : next;
}

/** Rejects when the page has no clipboard, as on plain HTTP off loopback, or the write throws. */
export async function copyText(
  clipboard: Pick<Clipboard, "writeText"> | undefined,
  text: string,
): Promise<void> {
  if (clipboard === undefined) throw new Error("the page has no clipboard");
  await clipboard.writeText(text);
}

export function dismissInvite(state: AccountsPanelState): AccountsPanelState {
  return state.phase === "ready" ? { ...state, invite: null } : state;
}

/** The link as an address a person can open: the reply's path and query against the page origin. */
export function inviteUrl(link: string, origin: string): string {
  return new URL(link, origin).href;
}

export const accountRoleLabel = (role: AccountRoleV1): string => role ?? "no role";

/** A role as a select option: a select keys its options by string, and no role has none. */
export interface AccountRoleOption {
  readonly key: string;
  readonly role: AccountRoleV1;
  readonly label: string;
}

/** Every role a select offers, in `ACCOUNT_ROLES` order. */
export const ACCOUNT_ROLE_OPTIONS: readonly AccountRoleOption[] = Object.freeze(
  ACCOUNT_ROLES.map((role) =>
    Object.freeze({ key: role ?? "none", role, label: accountRoleLabel(role) }),
  ),
);

/** The option that shows `role`. */
export const accountRoleOption = (role: AccountRoleV1): AccountRoleOption =>
  ACCOUNT_ROLE_OPTIONS.find((option) => option.role === role)!;

/** The full list `set-app-roles` sends after one checkbox changes, in the configuration's order. */
export function appRolesAfterToggle(
  appRoles: readonly string[],
  held: readonly string[],
  role: string,
  on: boolean,
): readonly string[] {
  return appRoles.filter((name) => (name === role ? on : held.includes(name)));
}

/** The statement's collection line: which collections have no access rule, so rules do not bind them. */
export function authCollectionsText(auth: SettingsAuthStatusV1): string {
  const { collections, omitted } = auth;
  if (collections === null) return "Collections could not be read.";
  if (collections.open.length === 0)
    return collections.ruled === 0
      ? "No collections yet."
      : `Every collection declares access (${String(collections.ruled)}).`;
  const names = `${collections.open.join(", ")}${
    omitted === undefined ? "" : `, and ${String(omitted)} more`
  }`;
  return `No access rule, so open to every caller: ${names}. ${
    collections.ruled === 0
      ? "None declares access."
      : `${String(collections.ruled)} declare access.`
  }`;
}

export function inviteStanding(invite: InviteV1, now: number): "used" | "expired" | "open" {
  if (invite.usedAt !== null) return "used";
  return invite.expiresAt <= now ? "expired" : "open";
}
