import { createMemo, Loading } from "solid-js";
import { query } from "@solidjs/router";
import { InviteForm } from "karst/catalog";
import { currentUser } from "karst/auth";
import { hole, instanceKey } from "karst/templates";

/**
 * Lets a platform admin invite someone by email, with an optional platform role, and shows the
 * invite link once to copy. Renders nothing for anyone else, so place it on any page. The user is
 * read on the server, and the read refetches when the page's user changes, which hides the form and
 * its link after a sign-out. Invites carry no app roles; an admin sets those in Studio.
 */
export function InviteMember() {
  const loadUserId = query(async () => {
    "use server";
    return currentUser()?.id ?? null;
  }, instanceKey());
  const userId = createMemo(async () => await loadUserId());
  return (
    <Loading fallback={null}>
      <InviteForm
        userId={userId()}
        heading={hole<string>("heading", {
          required: false,
          doc: "The form's heading. Defaults to Invite a member.",
        })}
      />
    </Loading>
  );
}
