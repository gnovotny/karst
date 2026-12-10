import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Button: {
      description: "Polymorphic action control with catalog styling.",
      guidance:
        "Use for an action with a visible label. Variant by role: `default` for the single main action of a view or form (its submit); `secondary` for every standard action beside it (Cancel, Back, Edit, Open, Retry); `ghost` for toolbar and row actions that should recede; `destructive` for an action that deletes or cannot be undone; `link` for an action inside running text (it drops the size's height and padding, so it sits on the line); `outline` only for the off state of a pressed toggle, a control over images, and a disclosure or picker trigger that shows its open state with `aria-expanded` (a Details toggle, a date picker, a filter popover; the catalog's Select trigger has the same bordered look, and an `aria-expanded` outline takes the hover look); `unstyled` drops the catalog look. Sizes: `xs` 24 px and `sm` 32 px high with 13 px text, `default` 36 px and `lg` 40 px with 16 px text; an icon alone is IconButton (label required), which takes the square sizes `icon-xs`, `icon-sm`, `icon` and `icon-lg`. While the button's own async work runs, pass `loading` (with `loadingLabel` to change its text) instead of `disabled`: it shows a spinner, sets `aria-busy`, blocks clicks and Enter, and keeps focus; disable the other buttons that must wait. Choose the rendered element with `as` only when its semantics stay correct, such as `as=\"a\"` with `href` for navigation.",
      section: "Controls and forms",
      directoryOrder: 0,
    },
  },
});
