import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    SwitchRoot: {
      description: "Root for a binary switch control.",
      guidance:
        "An immediate binary setting that applies when toggled; for a choice confirmed with a form, use Checkbox or RadioGroup. Compose SwitchControl with SwitchThumb plus optional label, description, and error message under this root.",
    },
    SwitchControl: {
      description: "Switch input and visible track rendered as one part.",
      guidance: "Place inside SwitchRoot and nest SwitchThumb as its child.",
    },
    SwitchDescription: {
      description: "Accessible supporting text for a switch.",
      guidance: "Place inside SwitchRoot.",
    },
    SwitchErrorMessage: {
      description: "Validation error message for a switch.",
      guidance: "Place inside SwitchRoot; visibility follows primitive validation state.",
    },
    SwitchLabel: {
      description: "Accessible label for a switch.",
      guidance: "Place inside SwitchRoot.",
    },
    SwitchThumb: {
      description: "Sliding visual thumb for a switch control.",
      guidance: "Place inside SwitchControl.",
    },
  },
  family: {
    id: "family/switch",
    title: "Switch",
    root: "SwitchRoot",
    members: [
      {
        exportName: "SwitchRoot",
      },
      {
        exportName: "SwitchLabel",
        ancestors: ["SwitchRoot"],
      },
      {
        exportName: "SwitchControl",
        ancestors: ["SwitchRoot"],
      },
      {
        exportName: "SwitchThumb",
        ancestors: ["SwitchRoot", "SwitchControl"],
      },
      {
        exportName: "SwitchDescription",
        ancestors: ["SwitchRoot"],
      },
      {
        exportName: "SwitchErrorMessage",
        ancestors: ["SwitchRoot"],
      },
    ],
    description:
      "Binary form control composed from control and thumb plus label and validation messaging.",
    guidance:
      "SwitchRoot owns checked and validation state. SwitchControl renders the input and track and contains SwitchThumb; label and messages are direct root parts.",
    section: "Controls and forms",
    directoryOrder: 9,
  },
  example: `import { SwitchRoot, SwitchControl, SwitchThumb, SwitchLabel } from "karst/catalog";

export function SwitchExample() {
  return (
    <SwitchRoot>
      <SwitchControl><SwitchThumb /></SwitchControl><SwitchLabel>Notifications</SwitchLabel>
    </SwitchRoot>
  );
}
`,
  probe: {
    text: "Notifications",
  },
});
