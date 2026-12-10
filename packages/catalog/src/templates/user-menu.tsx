import { createMemo, Loading } from "solid-js";
import { query } from "@solidjs/router";
import { UserMenuView } from "karst/catalog";
import { currentUser } from "karst/auth";
import { hole, instanceKey } from "karst/templates";

/**
 * The signed-in user's name, or their email when the name is blank, with Sign out; signed out, a
 * Sign in link. With auth disabled it renders nothing. Use in an app header. The user is read on
 * the server, and the read refetches when the page's user changes, such as a sign-in in another tab.
 */
export function UserMenu() {
  const loadUser = query(async () => {
    "use server";
    const user = currentUser();
    return user === null ? null : { id: user.id, name: user.name, email: user.email };
  }, instanceKey());
  const user = createMemo(async () => await loadUser());
  return (
    <Loading fallback={null}>
      <UserMenuView
        user={user()}
        signInPath={hole<string>("signInPath", {
          required: false,
          doc: "Path of the app's sign-in page, such as a route holding SignIn. Defaults to the gateway's sign-in page, returning to the current page.",
        })}
      />
    </Loading>
  );
}
