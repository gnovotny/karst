import type { JSX } from "@solidjs/web";
import { createSignal, Errored, onCleanup, Show } from "solid-js";
import ChevronsUpDownIcon from "@lucide/solid/icons/chevrons-up-down";
import LogOutIcon from "@lucide/solid/icons/log-out";

import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { Spinner } from "../ui/spinner";
import { ActionFailure } from "./action-failure";
import { authDisabled, signInHref, signOut } from "./auth-client";
import { ErrorState } from "./error-state";
import { PersonAvatar } from "./person-avatar";

type UserMenuUser = {
  /** The account's id: a new id is another user. */
  readonly id: string;
  readonly name: string;
  readonly email: string;
};

type UserMenuViewProps = {
  /**
   * The signed-in user, read by a query over `currentUser()` so it refetches when the page's user
   * changes; `null` signed out. Never a literal.
   * @binding
   */
  readonly user: UserMenuUser | null;
  /** Where Sign in links. Defaults to the gateway's sign-in page, returning to this page. */
  readonly signInPath?: string;
};

const shownName = (user: UserMenuUser): string => (user.name === "" ? user.email : user.name);

/** What the signed-out link can do: unknown until the sign-in view answers. */
type SignedOutState = "reading" | "auth-disabled" | "sign-in";

/**
 * The Sign in link, once the sign-in view answers that auth is on. Made each time the page becomes
 * signed out, so it asks again then, and one 503 or failed read hides nothing.
 */
const SignInLink = (props: { readonly signInPath?: string }): JSX.Element => {
  const [signedOut, setSignedOut] = createSignal<SignedOutState>("reading");
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });
  void authDisabled((url, init) => globalThis.fetch(url, init)).then((disabled) => {
    if (!disposed) setSignedOut(disabled ? "auth-disabled" : "sign-in");
  });
  const href = (): string =>
    props.signInPath ?? signInHref(`${location.pathname}${location.search}`);
  return (
    <Show when={signedOut() === "sign-in"}>
      <Button
        as="a"
        variant="secondary"
        size="sm"
        href={href()}
        // The gateway's page is no client route, so the Router must not take the click.
        rel={href().startsWith("/__karst/") ? "external" : undefined}
        data-user-menu="signed-out"
        onClick={(event: MouseEvent & { currentTarget: HTMLAnchorElement }) => {
          // Return to where the page is now, which client navigation may have changed.
          event.currentTarget.href = href();
        }}
      >
        Sign in
      </Button>
    </Show>
  );
};

// Signed in: an avatar and name that open a menu with the email and Sign out; the menu is the
// catalog DropdownMenu. A failed sign-out shows inline, as an Alert.
/**
 * The signed-in user's name, or their email when the name is blank, opening a menu with Sign out;
 * signed out, a Sign in link. With auth disabled it renders nothing. A failed user read shows
 * ErrorState in its place, and Try again reads the user again.
 */
const UserMenuView = (props: UserMenuViewProps): JSX.Element => {
  const [signingOut, setSigningOut] = createSignal(false);
  // A sign-out failure with the id of the user it belongs to: another user does not see it.
  const [failure, setFailure] = createSignal<{ readonly id: string; readonly message: string }>();
  const [menuOpen, setMenuOpen] = createSignal(false);
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });
  const requestSignOut = async (id: string): Promise<void> => {
    if (signingOut()) return;
    setSigningOut(true);
    setFailure(undefined);
    // The page's user watch sees this call and refetches the user's query, which signs the menu out.
    const result = await signOut((url, init) => globalThis.fetch(url, init));
    if (disposed) return;
    setSigningOut(false);
    // A failure stays in the open menu, where it has room even in a narrow navigation bar.
    if (result.kind === "failed") setFailure({ id, message: result.message });
    else setMenuOpen(false);
  };
  // The user is read here, in render, so a failed read reaches this Errored.
  return (
    <Errored
      fallback={(error, reset) => (
        <ErrorState
          error={error()}
          onRetry={reset}
          class="flex-row flex-wrap gap-2 p-0 text-start [&_p]:text-xs [&_svg]:size-3.5"
        />
      )}
    >
      <Show when={props.user} fallback={<SignInLink signInPath={props.signInPath} />}>
        {(user) => (
          <div class="flex min-w-0 flex-col gap-2" data-user-menu="signed-in">
            <DropdownMenu open={menuOpen()} onOpenChange={setMenuOpen}>
              <DropdownMenuTrigger
                as={Button}
                variant="ghost"
                class="w-full min-w-0 justify-start gap-2 px-2"
              >
                <PersonAvatar name={shownName(user())} />
                <span class="truncate text-sm font-medium" data-user-menu-label="">
                  {shownName(user())}
                </span>
                <ChevronsUpDownIcon class="ml-auto size-4 shrink-0 text-muted-foreground" />
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuLabel class="grid">
                  <span class="truncate text-sm font-medium text-foreground">
                    {shownName(user())}
                  </span>
                  <Show when={user().name !== ""}>
                    <span class="truncate">{user().email}</span>
                  </Show>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  closeOnSelect={false}
                  disabled={signingOut()}
                  onSelect={() => void requestSignOut(user().id)}
                >
                  <Show when={signingOut()} fallback={<LogOutIcon class="size-4" />}>
                    <Spinner class="size-4" />
                  </Show>
                  Sign out
                </DropdownMenuItem>
                <Show when={failure()?.id === user().id ? failure()?.message : undefined}>
                  {(message) => (
                    <div class="max-w-64 p-1">
                      <ActionFailure message={message()} />
                    </div>
                  )}
                </Show>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </Show>
    </Errored>
  );
};

export { UserMenuView };
export type { UserMenuViewProps, UserMenuUser };
