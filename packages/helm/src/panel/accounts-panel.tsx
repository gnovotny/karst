import type { JSX } from "@solidjs/web";
import {
  Button,
  Callout,
  Checkbox,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  TextField,
  TextFieldInput,
} from "@karst/catalog";
import { createSignal, For, onCleanup, onSettled, Show } from "solid-js";
import type { SettingsAuthStatusV1 } from "@karst/chat/settings-protocol";

import type { AccountRoleV1 } from "../accounts-protocol";
import { signOut, type AccountsChannel, type AccountsReply } from "./accounts-channel";
import {
  accountRoleLabel,
  accountRoleOption,
  ACCOUNT_ROLE_OPTIONS,
  ACCOUNTS_LOADING,
  appRolesAfterToggle,
  copyText,
  dismissInvite,
  inviteStanding,
  inviteUrl,
  authCollectionsText,
  reduceAccountsReply,
  reduceAccountsReread,
  type AccountRoleOption,
  type AccountsPanelState,
} from "./accounts-model";
import { CenteredFailure } from "./centered-state";
import { HELM_OVERLAY_MARKS } from "./helm-theme";
import { RowCard, CardRow, TitledSection } from "./settings-layout";

/** What auth covers and what it leaves open, from the settings snapshot; shown to admins and authors. */
export function AuthStatement(props: { readonly auth: SettingsAuthStatusV1 }): JSX.Element {
  const [signingOut, setSigningOut] = createSignal(false);
  const [signOutFailure, setSignOutFailure] = createSignal<string | null>(null);
  const requestSignOut = async (): Promise<void> => {
    setSigningOut(true);
    setSignOutFailure(null);
    const result = await signOut((url, init) => globalThis.fetch(url, init));
    if (result.kind === "signed-out") {
      // A document's role is fixed when served, so only a new document shows the signed-out page.
      location.reload();
      return;
    }
    setSignOutFailure(result.message);
    setSigningOut(false);
  };
  return (
    <TitledSection data-auth-statement="" title="Auth">
      <RowCard>
        <CardRow
          title="Auth is on"
          description={
            <For each={props.auth.lines}>{(line) => <span class="block">{line}</span>}</For>
          }
        >
          <Button
            type="button"
            size="sm"
            variant="secondary"
            loading={signingOut()}
            data-login-action="sign-out"
            onClick={() => void requestSignOut()}
          >
            Sign out
          </Button>
        </CardRow>
        <CardRow
          title="Collections"
          description={<span data-auth-collections="">{authCollectionsText(props.auth)}</span>}
        />
      </RowCard>
      <Show when={signOutFailure()}>
        {(failure) => (
          <Callout variant="error" role="alert">
            {failure()}
          </Callout>
        )}
      </Show>
    </TitledSection>
  );
}

/** A role select at the height of a small button, keyed by `accountRoleOption`. */
function RoleSelect(props: {
  readonly label: string;
  readonly value: AccountRoleV1;
  readonly disabled?: boolean;
  readonly onChange: (role: AccountRoleV1) => void;
}): JSX.Element {
  return (
    <Select<AccountRoleOption>
      options={[...ACCOUNT_ROLE_OPTIONS]}
      optionValue="key"
      optionTextValue="label"
      disallowEmptySelection
      value={accountRoleOption(props.value)}
      disabled={props.disabled}
      onChange={(option) => {
        if (option) props.onChange(option.role);
      }}
      itemComponent={(item) => <SelectItem item={item.item}>{item.item.rawValue.label}</SelectItem>}
    >
      <SelectTrigger aria-label={props.label} data-accounts-role="" class="h-8 w-28 text-xs">
        <SelectValue<AccountRoleOption>>{(state) => state.selectedOption()?.label}</SelectValue>
      </SelectTrigger>
      <SelectContent {...HELM_OVERLAY_MARKS} />
    </Select>
  );
}

/**
 * Accounts and invites for an admin. It shows nothing until a status read succeeds: the route is
 * admin-only, so an author's read (403) and a signed-out one leave the section absent, without an
 * error. A refusal during use keeps the old state with its code; losing standing during use closes
 * the section with one line saying why. `onReread` hands the parent a read to run on tab return.
 * The role selects and app-role boxes show the held state: a refused change leaves them as they were.
 */
export function AccountsSection(props: {
  readonly channel: AccountsChannel;
  readonly onReread?: (read: () => void) => void;
}): JSX.Element {
  const [state, setState] = createSignal<AccountsPanelState>(ACCOUNTS_LOADING);
  // The command that runs: its button shows `loading`, every other control waits disabled.
  const [running, setRunning] = createSignal<string | null>(null);
  const busy = (): boolean => running() !== null;
  const waits = (action: string): boolean => busy() && running() !== action;
  const [inviteEmail, setInviteEmail] = createSignal("");
  const [inviteRole, setInviteRole] = createSignal<AccountRoleV1>(null);
  const [copyFailed, setCopyFailed] = createSignal(false);
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });

  /** One command at a time; its reply is the new state. */
  const run = async (
    send: () => Promise<AccountsReply>,
    reduce = reduceAccountsReply,
    action = "read",
  ): Promise<AccountsReply | null> => {
    if (busy()) return null;
    setRunning(action);
    setCopyFailed(false);
    try {
      const reply = await send();
      if (!disposed) setState(reduce(state(), reply));
      return reply;
    } finally {
      if (!disposed) setRunning(null);
    }
  };
  onSettled(() => {
    void run(() => props.channel.status());
  });
  props.onReread?.(() => {
    const { phase } = state();
    if (!disposed && (phase === "ready" || phase === "failed"))
      void run(() => props.channel.status(), reduceAccountsReread);
  });

  const closed = () => {
    const current = state();
    return current.phase === "closed" ? current : null;
  };
  const ready = () => {
    const current = state();
    return current.phase === "ready" ? current : null;
  };
  const failed = () => {
    const current = state();
    return current.phase === "failed" ? current : null;
  };

  return (
    <>
      <Show when={closed()}>
        {(ended) => (
          <TitledSection title="Accounts">
            <Callout variant="warning" role="alert" data-accounts-closed="">
              {ended().message}
            </Callout>
          </TitledSection>
        )}
      </Show>
      <Show when={failed()}>
        {(failure) => (
          <TitledSection title="Accounts">
            <RowCard>
              <CenteredFailure class="p-4" data-accounts-read-error="">
                <p>{failure().message}</p>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  loading={busy()}
                  data-accounts-action="retry-read"
                  onClick={() => {
                    setState(ACCOUNTS_LOADING);
                    void run(() => props.channel.status());
                  }}
                >
                  Retry
                </Button>
              </CenteredFailure>
            </RowCard>
          </TitledSection>
        )}
      </Show>
      <Show when={ready()}>
        {(current) => (
          <>
            <TitledSection data-accounts="" title="Accounts">
              <Show when={current().notice}>
                {(text) => (
                  <Callout variant="warning" role="alert" data-accounts-notice="">
                    {text()}
                  </Callout>
                )}
              </Show>
              <RowCard data-accounts-list="">
                <For each={current().status.accounts}>
                  {(account) => {
                    const you = (): boolean => account.id === current().status.callerId;
                    return (
                      <CardRow
                        data-accounts-account={account.id}
                        title={
                          <>
                            <span class="break-all">{account.email}</span>
                            <Show when={account.name !== ""}>
                              <span class="font-normal text-muted-foreground">
                                {" "}
                                ({account.name})
                              </span>
                            </Show>
                            <Show when={you()}>
                              <span class="font-normal text-muted-foreground"> (you)</span>
                            </Show>
                          </>
                        }
                        description={
                          <>
                            {account.hasLiveSessions ? "Signed in" : "No live session"}
                            <Show when={you()}>
                              <span class="block">
                                Lowering your own role or revoking your own sessions ends your
                                access here.
                              </span>
                            </Show>
                          </>
                        }
                        below={
                          <Show when={current().status.appRoles.length > 0}>
                            <div
                              class="flex flex-wrap items-center gap-x-4 gap-y-2"
                              data-accounts-app-roles=""
                            >
                              <For each={current().status.appRoles}>
                                {(role) => (
                                  <Checkbox
                                    class="items-center text-xs"
                                    disabled={busy()}
                                    checked={account.roles.includes(role)}
                                    onChange={(checked: boolean) =>
                                      void run(() =>
                                        props.channel.setAppRoles(
                                          account.id,
                                          appRolesAfterToggle(
                                            current().status.appRoles,
                                            account.roles,
                                            role,
                                            checked,
                                          ),
                                        ),
                                      )
                                    }
                                  >
                                    {role}
                                  </Checkbox>
                                )}
                              </For>
                            </div>
                          </Show>
                        }
                      >
                        <RoleSelect
                          label={`Role of ${account.email}`}
                          value={account.role}
                          disabled={busy()}
                          onChange={(role) =>
                            void run(() => props.channel.setRole(account.id, role))
                          }
                        />
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={waits(`revoke:${account.id}`) || !account.hasLiveSessions}
                          loading={running() === `revoke:${account.id}`}
                          data-accounts-action="revoke-sessions"
                          onClick={() =>
                            void run(
                              () => props.channel.revokeSessions(account.id),
                              reduceAccountsReply,
                              `revoke:${account.id}`,
                            )
                          }
                        >
                          Revoke sessions
                        </Button>
                      </CardRow>
                    );
                  }}
                </For>
              </RowCard>
            </TitledSection>
            <TitledSection data-accounts-invites="" title="Invites">
              <Show when={current().invite}>
                {(created) => {
                  const url = (): string => inviteUrl(created().link, window.location.origin);
                  return (
                    <RowCard data-accounts-created="">
                      <CardRow
                        title="Invite link"
                        description="It is shown once; only a hash is stored."
                        below={
                          <>
                            <TextField value={url()} readOnly>
                              <TextFieldInput
                                aria-label="Invite link"
                                class="h-8 font-mono text-xs"
                                onFocus={(event) => event.currentTarget.select()}
                              />
                            </TextField>
                            <Show when={copyFailed()}>
                              <p class="mt-2 text-xs text-destructive">
                                Copy failed; select the link above.
                              </p>
                            </Show>
                          </>
                        }
                      >
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          data-accounts-action="copy-invite"
                          onClick={() => {
                            setCopyFailed(false);
                            copyText(navigator.clipboard, url()).catch(() => setCopyFailed(true));
                          }}
                        >
                          Copy
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          data-accounts-action="dismiss-invite"
                          onClick={() => setState(dismissInvite(state()))}
                        >
                          Done
                        </Button>
                      </CardRow>
                    </RowCard>
                  );
                }}
              </Show>
              <RowCard>
                <For
                  each={current().status.invites}
                  fallback={
                    <CardRow size="compact" title="No invites" class="text-muted-foreground" />
                  }
                >
                  {(invite) => (
                    <CardRow
                      size="compact"
                      data-accounts-invite={invite.id}
                      title={invite.email ?? "Anyone with the link"}
                      description={`${accountRoleLabel(invite.role)}, ${inviteStanding(invite, Date.now())} until ${new Date(invite.expiresAt).toLocaleString()}`}
                    >
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={waits(`invite:${invite.id}`)}
                        loading={running() === `invite:${invite.id}`}
                        data-accounts-action="revoke-invite"
                        onClick={() =>
                          void run(
                            () => props.channel.revokeInvite(invite.id),
                            reduceAccountsReply,
                            `invite:${invite.id}`,
                          )
                        }
                      >
                        Revoke
                      </Button>
                    </CardRow>
                  )}
                </For>
                <CardRow
                  title="New invite"
                  description="An email binds the invite to that address. Unless mail is set up, nothing proves the address: whoever holds the link can sign up as it."
                  below={
                    <form
                      class="flex flex-wrap items-center gap-2"
                      data-accounts-invite-form=""
                      onSubmit={(event) => {
                        event.preventDefault();
                        const email = inviteEmail().trim();
                        void run(
                          () =>
                            props.channel.createInvite({
                              role: inviteRole(),
                              ...(email === "" ? {} : { email }),
                            }),
                          reduceAccountsReply,
                          "create-invite",
                        ).then((reply) => {
                          if (reply?.kind === "served") setInviteEmail("");
                        });
                      }}
                    >
                      <TextField
                        class="min-w-40 flex-1"
                        value={inviteEmail()}
                        onChange={setInviteEmail}
                      >
                        <TextFieldInput
                          aria-label="Invite email (optional)"
                          placeholder="Email (optional)"
                          class="h-8"
                          autocomplete="off"
                          spellcheck={false}
                        />
                      </TextField>
                      <RoleSelect
                        label="Invite role"
                        value={inviteRole()}
                        onChange={setInviteRole}
                      />
                      <Button
                        type="submit"
                        size="sm"
                        disabled={waits("create-invite")}
                        loading={running() === "create-invite"}
                        data-accounts-action="create-invite"
                      >
                        Create invite
                      </Button>
                    </form>
                  }
                />
              </RowCard>
            </TitledSection>
          </>
        )}
      </Show>
    </>
  );
}
