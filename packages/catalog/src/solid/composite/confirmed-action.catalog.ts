import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    ConfirmedAction: {
      description:
        "Button that runs an async action only after the person confirms host-generated text in an alert dialog.",
      guidance:
        'Pass the confirmation text verbatim and a run function that calls the server entry. The dialog is titled with label, and its confirm button repeats it (Delete, not Confirm). Cancel makes no call; the confirm button calls run once, keeps the dialog open with the error in a destructive Alert on failure, and calls onDone after success. The dialog opens with focus on the confirm button for either variant; pass initialFocus="cancel" to open it on Cancel. With `hold`, holding the button for one second runs the action with no dialog, and the confirmation text and a hold hint show under the button (so give it room, as on a detail page or a settings section, not in a table row); a press that is not a full hold opens the dialog as usual. A held run shows loading on the button and a failure under it. Inside an ActionMenu it is one of the menu\'s items instead of a button, a destructive one last in danger text; hold does not apply there.',
      relatedExports: ["AlertDialog", "Button", "CreateRecordForm", "HoldButton"],
      section: "Overlays and feedback",
      directoryOrder: 2,
      directoryNote: "confirm action",
    },
  },
});
