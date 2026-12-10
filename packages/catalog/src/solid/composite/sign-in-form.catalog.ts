import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    SignInForm: {
      requires: "authEnabled",
      description:
        "Sign-in inside the app's own page, offering what the gateway's /__karst/sign-in offers: password, email code, single sign-on and account creation.",
      guidance:
        "Needs auth.enabled. Place it where a signed-out visitor should sign in, typically as the fallback of a Show over currentUser(). Optional returnPath (a path on this origin; defaults to the current page) is where a sign-in lands, by a full page load, and optional heading defaults to Sign in. The server decides which methods show; with auth disabled it says so, and with the account store down it links to /__karst/sign-in. Invite links and refused single sign-on stay on /__karst/sign-in. Each form's main button spans the form; its other actions are small ghost buttons under it. Sign in and Create account are tabs; an email code goes in a six-slot code field and is sent once complete, and Send a new code counts down 30 seconds after each sent code.",
      relatedExports: ["Button", "TextField", "OTPField", "Tabs"],
      section: "Controls and forms",
      directoryNote: "sign in or create an account",
    },
  },
});
