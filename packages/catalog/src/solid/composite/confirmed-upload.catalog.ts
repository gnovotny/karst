import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    ConfirmedUpload: {
      description:
        "File picker and confirmation dialog that grants, uploads and attaches one file only after confirmation.",
      guidance:
        "Use the same admitted MIME list for accept and the server Storage.grantUpload policy. The dialog takes one file by click or drop; a dropped file outside accept is refused in the dialog, and the chosen file shows as a chip with Remove. grant returns the server-minted token; attach writes the whole blob value into a blob field, with a progress bar while it runs. Cancel sends nothing. Failures remain in the dialog and preserve the chosen file for retry; onDone runs only after attach succeeds. Inside an ActionMenu its button is one of the menu's items.",
      relatedExports: ["FileView", "ConfirmedAction"],
      section: "Overlays and feedback",
    },
  },
});
