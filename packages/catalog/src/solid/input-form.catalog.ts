import { catalogEntry } from "../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    InputForm: {
      section: "Controls and forms",
      description: "Standalone input template form with host submit and Cancel.",
      guidance:
        "Use the input templates; their NF fill supplies admitted fields and schemas. In wizard mode a Steps header lists every step label above the fields, with earlier steps completed and the current step active; a step change slides the step in and focuses its first field. Cancel sits at the start of the button row, Back and Next or Submit at its end.",
    },
  },
});
