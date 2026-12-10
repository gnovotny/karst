import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    ActionMenu: {
      description:
        "A quiet \"⋯\" button that opens a menu of a row's or record's actions, each child action shown as one item.",
      guidance:
        "Put actions in its children: ConfirmedAction, ConfirmedUpload, CreateRecordForm (an edit or dialog form), RecordFormButton (with its RecordFormDialog beside it) and ActionButton each become one item, and ChoiceAction a submenu, in order, and a destructive ConfirmedAction sits last after a separator in danger text. Their dialogs stay mounted in the ActionMenu, so they outlive the menu. leading ([{ content: () => text, onSelect }]) lists items before the children's, in order. Without any item it renders no button. label names the button for assistive technology; it defaults to Actions. Place it at the end of a table row (a DataTable cell shrinks to it) or a record's heading.",
      relatedExports: ["ActionButton", "ConfirmedAction", "DropdownMenu", "RecordFormButton"],
      section: "Overlays and feedback",
      directoryOrder: 14,
      directoryNote: "row actions menu",
    },
    ActionButton: {
      description:
        "A small secondary button, or link with href, that becomes an item inside an ActionMenu.",
      guidance:
        "Children are the text. Give href for a link (the router handles it as any link) or onClick for a button; variant and size style it like Button outside a menu (defaults secondary and sm).",
      relatedExports: ["ActionMenu", "Button"],
    },
    ChoiceAction: {
      description:
        'Sets one value from a fixed list: inside an ActionMenu a submenu such as "Status ▸" of radio items, elsewhere a button opening them.',
      guidance:
        "label names the submenu or button; options ([{ value, label }]) are its radio items in order; value is the current one, checked (null checks none). Picking another value calls run(value) at once, with no dialog, and closes the menu; while it runs the item is disabled, and a rejection's message shows beside the menu's trigger. Picking the checked value does nothing.",
      relatedExports: ["ActionMenu", "DropdownMenu"],
    },
  },
  family: {
    id: "family/action-menu",
    title: "Action Menu",
    root: "ActionMenu",
    members: [{ exportName: "ActionMenu" }],
    description: "A row's or record's actions behind one \"⋯\" button.",
    guidance:
      "ActionMenu collects the actions placed in it as menu items; the same actions outside it render as buttons.",
    section: "Overlays and feedback",
    directoryOrder: 14,
  },
  example: `import { ActionButton, ActionMenu, ConfirmedAction } from "karst/catalog";

export function ActionMenuExample() {
  return (
    <ActionMenu>
      <ActionButton href="/contacts/1">Open</ActionButton>
      <ConfirmedAction
        label="Delete"
        variant="destructive"
        confirmation="Delete this contact."
        run={async () => {}}
      />
    </ActionMenu>
  );
}
`,
  probe: { selector: "[data-slot=action-menu] button" },
});
