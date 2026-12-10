import { catalogEntry } from "../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    OptionPickerForm: {
      section: "Controls and forms",
      description: "Standalone input template form with host submit and Cancel.",
      guidance: "Use the input templates; their NF fill supplies admitted fields and schemas.",
    },
    ConfirmForm: {
      section: "Controls and forms",
      description: "Standalone input template form with host submit and Cancel.",
      guidance: "Use the input templates; their NF fill supplies admitted fields and schemas.",
    },
    ChoicesForm: {
      section: "Controls and forms",
      description:
        "Standalone form of up to five choice questions, one per page with lettered options, host submit, a Use your defaults skip and a summary of the answers.",
      guidance:
        'Pass questions [{ question, why?, options?: [{ label, description?, recommended? }], allow_multiple?, allow_custom? }], submit(answers) and skip(). One question shows at a time: its options are lettered A, B, C (letter keys pick them), the next letter is a "Something else" text field unless allow_custom is false (Shift+Enter breaks its line), and a single pick moves on by itself; Back, Skip (an empty answer) and Next lead through the pages, and Done on the last page calls submit. submit receives one { question, selected, custom } per question in order: selected holds option labels, custom the typed text, never both. The host\'s issues show on their question\'s page; a submit or skip that rejects shows its error and leaves the form open to retry. The corner close button is "Use your defaults" and calls skip(). After submit or skip the form shows a summary; pass resolution={{ status: "answered", answers }} or resolution={{ status: "skipped" }} to show only the summary of a form that ended earlier. It has no Cancel.',
    },
  },
});
