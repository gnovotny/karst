import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    InviteForm: {
      requires: "authEnabled",
      description:
        "A platform admin's invite form: an email and an optional platform role make an invite link, shown once with Copy. Renders nothing for anyone else.",
      guidance:
        "Place the InviteMember template rather than this component: it supplies userId from a query over currentUser(), which refetches when the page's user changes. Each time userId changes the form asks the gateway whether the caller is an admin and hides any link it showed; anyone else, a failed answer, or auth disabled renders nothing. The email binds the invite to that address; with mail off nothing proves it. The role is none, author or admin. App roles are not set here; an admin sets them in Studio. Optional heading.",
      relatedExports: ["Button", "TextField", "Select"],
      section: "Controls and forms",
    },
  },
});
