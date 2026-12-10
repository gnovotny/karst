import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    ButtonGroup: {
      description: "Row or column of buttons joined at their edges, such as a split button.",
      guidance:
        "Place Button, a DropdownMenuTrigger rendered as Button, ButtonGroupText or ButtonGroupSeparator directly inside; give the group an aria-label. For a split button, put the main action first and a chevron DropdownMenuTrigger with its own aria-label after it. Disable each part yourself: when no menu item can run, disable the trigger too.",
    },
    ButtonGroupSeparator: {
      description: "Divider line between two joined buttons.",
      guidance:
        "Place between buttons of a filled variant such as secondary; outline buttons share their border and need none. It dims while any button in the group is disabled.",
    },
    ButtonGroupText: {
      description: "Static text segment joined to the group's buttons.",
      guidance: "Place inside ButtonGroup for a label or value beside its buttons.",
    },
  },
  family: {
    id: "family/button-group",
    title: "Button Group",
    root: "ButtonGroup",
    members: [
      {
        exportName: "ButtonGroup",
      },
      {
        exportName: "ButtonGroupSeparator",
        ancestors: ["ButtonGroup"],
      },
      {
        exportName: "ButtonGroupText",
        ancestors: ["ButtonGroup"],
      },
    ],
    description: "Buttons joined in one row or column, including the split button.",
    guidance:
      "ButtonGroup squares the inner corners of its direct children; nest a ButtonGroup to space sub-groups apart.",
    section: "Controls and forms",
  },
  example: `import { ChevronDown } from "@lucide/solid";
import {
  Button,
  ButtonGroup,
  ButtonGroupSeparator,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "karst/catalog";

export function ButtonGroupExample() {
  return (
    <ButtonGroup aria-label="Save">
      <Button variant="secondary">Save</Button>
      <ButtonGroupSeparator />
      <DropdownMenu placement="bottom-end">
        <DropdownMenuTrigger as={Button} variant="secondary" class="px-2" aria-label="Save options">
          <ChevronDown />
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Save as draft</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>
  );
}
`,
  probe: {
    text: "Save",
  },
});
