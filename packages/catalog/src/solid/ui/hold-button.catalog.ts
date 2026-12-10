import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    HoldButton: {
      description:
        "Button that acts only after it is held, with a fill that grows while the pointer, Enter or Space is down.",
      guidance:
        "For a destructive or hard-to-undo action that a person confirms without a dialog. For an action that calls a server entry, use ConfirmedAction with `hold`; use HoldButton when you own the second step. Pass `onHold` (runs after a one-second hold) and `onPress`: a press that was not a full hold, such as a tap, a short key press or a screen reader's click, calls `onPress`, where you ask again in a second step (a Confirm button), so the action always has a path that needs no holding. Letting go early, leaving the button or moving focus away starts the hold over. Show visible text near it that says to hold, such as \"Hold the button to confirm, or press it to confirm in a second step\", and point `aria-describedby` at it. Takes Button's `variant`, `size`, `disabled` and `loading`.",
      relatedExports: ["Button", "ConfirmedAction"],
      section: "Controls and forms",
    },
  },
});
