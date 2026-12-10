import { SignInForm } from "karst/catalog";
import { hole } from "karst/templates";

/**
 * Sign-in inside the app's own page: password, email code, single sign-on and account creation, as
 * the project's auth configuration allows. Needs auth enabled. Place it as the fallback of a Show
 * over the signed-in user. A sign-in finishes by loading returnPath.
 */
export function SignIn() {
  return (
    <SignInForm
      heading={hole<string>("heading", {
        required: false,
        doc: "The heading above the form. Defaults to Sign in.",
      })}
      returnPath={hole<string>("returnPath", {
        required: false,
        doc: "The path on this origin to load after signing in, for example /tasks. Defaults to the current page.",
      })}
    />
  );
}
