import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, createUniqueId, Errored, onCleanup, Show } from "solid-js";
import CheckIcon from "@lucide/solid/icons/check";
import CopyIcon from "@lucide/solid/icons/copy";

import { Button } from "../ui/button";
import { IconButton } from "../ui/icon-button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { ActionFailure } from "./action-failure";
import { TextField, TextFieldDescription, TextFieldInput, TextFieldLabel } from "../ui/text-field";
import { canInvite, createInvite, INVITE_ROLES, type InviteRole } from "./auth-client";
import { ErrorState } from "./error-state";

type InviteFormProps = {
  /**
   * The signed-in user's id, read by a query over `currentUser()` so it refetches when the page's
   * user changes; `null` signed out. Never a literal.
   * @binding
   */
  readonly userId: string | null;
  /** Defaults to Invite a member. */
  readonly heading?: string;
};

// Select options are keys; "none" stands for no platform role.
const roleOption = (role: InviteRole): string => role ?? "none";
const roleOfOption = (value: string): InviteRole =>
  value === "none" ? null : (value as NonNullable<InviteRole>);
const roleLabel = (role: InviteRole): string => role ?? "No platform role";

/** The copy icon and its check swap in: a fade from a quarter size. */
const SWAP = "size-4 animate-in fade-in-0 zoom-in-25 duration-200 ease-out";

/**
 * A platform admin's invite form: an email and an optional platform role make an invite whose link
 * is shown once. It asks whether the caller can invite each time the page's user changes, and
 * renders nothing for anyone but an admin, nor while it asks. A failed user read shows ErrorState
 * in its place, and Try again reads the user again.
 */
const InviteForm = (props: InviteFormProps): JSX.Element => {
  // Keyed on the id, read here in render so a failed read reaches this Errored: a refetch that
  // reads the same user keeps the form, and a new user gets a new one, without the link before.
  const userId = createMemo(() => props.userId);
  return (
    <Errored
      fallback={(error, reset) => (
        <ErrorState
          error={error()}
          onRetry={reset}
          class="flex-row flex-wrap gap-2 p-0 text-start"
        />
      )}
    >
      <Show when={userId()} keyed>
        {(id) => <InviteCard userId={id} heading={props.heading} />}
      </Show>
    </Errored>
  );
};

/** `userId`'s form: it asks once whether they can invite, and shows nothing until they can. */
const InviteCard = (props: { readonly userId: string; readonly heading?: string }): JSX.Element => {
  const [admin, setAdmin] = createSignal(false);
  const [email, setEmail] = createSignal("");
  const [role, setRole] = createSignal<InviteRole>(null);
  const [busy, setBusy] = createSignal(false);
  const [link, setLink] = createSignal<string | null>(null);
  const [failure, setFailure] = createSignal<string | null>(null);
  const [copyFailed, setCopyFailed] = createSignal(false);
  const [copied, setCopied] = createSignal(false);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  const headingId = createUniqueId();
  const fetch = (url: string, init: RequestInit) => globalThis.fetch(url, init);
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    clearTimeout(copiedTimer);
  });
  void canInvite(fetch).then((can) => {
    if (!disposed) setAdmin(can);
  });
  const submit = async (): Promise<void> => {
    if (busy()) return;
    setBusy(true);
    setFailure(null);
    setCopyFailed(false);
    const typed = email().trim();
    const result = await createInvite(fetch, location.origin, {
      role: role(),
      ...(typed === "" ? {} : { email: typed }),
    });
    // An invite the user before made is not shown to the next: their form is gone.
    if (disposed) return;
    setBusy(false);
    if (result.kind === "failed") {
      setFailure(result.message);
      return;
    }
    setLink(result.link);
    setEmail("");
  };
  // The copy button shows a check for 1.5 s.
  const copy = (text: string): void => {
    setCopyFailed(false);
    const clipboard = globalThis.navigator?.clipboard;
    if (clipboard === undefined) return void setCopyFailed(true);
    clipboard.writeText(text).then(
      () => {
        if (disposed) return;
        setCopied(true);
        clearTimeout(copiedTimer);
        copiedTimer = setTimeout(() => setCopied(false), 1500);
      },
      () => setCopyFailed(true),
    );
  };
  // A settings section: a muted heading over one card.
  return (
    <Show when={admin()}>
      <section class="grid gap-2" aria-labelledby={headingId} data-invite-form="">
        <h3 id={headingId} class="px-1 text-sm text-muted-foreground">
          {props.heading ?? "Invite a member"}
        </h3>
        <div class="grid gap-4 rounded-xl border bg-card p-4 text-card-foreground">
          <Show when={link()}>
            {(created) => (
              <div class="grid gap-1.5" data-invite-link="">
                <div class="flex items-center gap-2">
                  <TextField value={created()} readOnly class="min-w-0 flex-1">
                    <TextFieldInput
                      aria-label="Invite link"
                      class="font-mono text-xs"
                      onFocus={(event: FocusEvent) =>
                        (event.currentTarget as HTMLInputElement).select()
                      }
                    />
                  </TextField>
                  <span class="sr-only" aria-live="polite">
                    {copied() ? "Copied" : ""}
                  </span>
                  <IconButton
                    label={copied() ? "Copied" : "Copy link"}
                    variant="secondary"
                    onClick={() => copy(created())}
                  >
                    <Show when={copied()} fallback={<CopyIcon class={SWAP} />}>
                      <CheckIcon class={SWAP} />
                    </Show>
                  </IconButton>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setLink(null)}>
                    Done
                  </Button>
                </div>
                <p class="text-xs text-muted-foreground">
                  Invite link. It is shown once; only a hash is stored.
                </p>
                <Show when={copyFailed()}>
                  <p class="text-xs text-destructive">Copy failed; select the link above.</p>
                </Show>
              </div>
            )}
          </Show>
          <form
            class="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <TextField value={email()} onChange={setEmail}>
              <TextFieldLabel>Email (optional)</TextFieldLabel>
              <TextFieldInput type="email" autocomplete="off" spellcheck={false} />
              <TextFieldDescription>
                Binds the invite to this address. Unless mail is set up, nothing proves it: whoever
                holds the link can sign up as it.
              </TextFieldDescription>
            </TextField>
            <div class="flex flex-wrap items-center gap-2">
              <Select<string>
                options={INVITE_ROLES.map(roleOption)}
                value={roleOption(role())}
                onChange={(value: string | null) => {
                  if (value !== null) setRole(roleOfOption(value));
                }}
                itemComponent={(item) => (
                  <SelectItem item={item.item}>
                    {roleLabel(roleOfOption(item.item.rawValue))}
                  </SelectItem>
                )}
              >
                <SelectTrigger aria-label="Platform role" class="h-8 w-48">
                  <SelectValue<string>>
                    {(state) => roleLabel(roleOfOption(state.selectedOption()))}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent />
              </Select>
              <Button type="submit" size="sm" loading={busy()}>
                Create invite
              </Button>
            </div>
            <Show when={failure()}>{(message) => <ActionFailure message={message()} />}</Show>
          </form>
        </div>
      </section>
    </Show>
  );
};

export { InviteForm };
export type { InviteFormProps };
