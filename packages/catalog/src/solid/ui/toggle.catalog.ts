import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Toggle: {
      description: "Standalone two-state toggle button.",
      guidance:
        "Use for an independently pressed action; group multiple related choices with ToggleGroup instead. Hover shows a faint fill; pressed shows a raised card chip with foreground text, like a selected tab. The outline variant adds a border. An icon-only toggle needs aria-label.",
      section: "Controls and forms",
      directoryOrder: 10,
    },
  },
});
