import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    UserMenuView: {
      requires: "authEnabled",
      description:
        "The signed-in user's name, or their email when the name is blank, with Sign out; signed out, a Sign in link; nothing with auth disabled.",
      guidance:
        "Place the UserMenu template rather than this component: it supplies user from a query over currentUser(), which refetches when the page's user changes. user is { id, name, email } or null. Sign out posts to the gateway; a failure keeps the user shown with the code. Signed out it shows Sign in only once the gateway answers that auth is enabled; optional signInPath replaces the gateway's sign-in page, which otherwise returns to the current page.",
      relatedExports: ["Button"],
      section: "Layout and navigation",
    },
  },
});
