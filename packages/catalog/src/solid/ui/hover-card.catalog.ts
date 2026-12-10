import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    HoverCard: {
      description: "Root for supplementary content revealed by hovering or focusing a trigger.",
      guidance: "Compose HoverCardTrigger and HoverCardContent under this root.",
    },
    HoverCardContent: {
      description: "Portalled popup surface for hover-card details.",
      guidance:
        "Place inside HoverCard; it creates its own portal and applies positioned popup behavior.",
    },
    HoverCardTrigger: {
      description: "Interactive reference that reveals hover-card content.",
      guidance: "Place inside HoverCard around the reference content.",
    },
  },
  family: {
    id: "family/hover-card",
    title: "Hover Card",
    root: "HoverCard",
    members: [
      {
        exportName: "HoverCard",
      },
      {
        exportName: "HoverCardTrigger",
        ancestors: ["HoverCard"],
      },
      {
        exportName: "HoverCardContent",
        ancestors: ["HoverCard"],
      },
    ],
    description: "Supplementary popup composed from a root, trigger, and portalled content.",
    guidance:
      "HoverCard owns disclosure timing; HoverCardTrigger is the reference and HoverCardContent is the positioned surface.",
    section: "Overlays and feedback",
    directoryOrder: 9,
  },
  example: `import { HoverCard, HoverCardTrigger, HoverCardContent } from "karst/catalog";

export function HoverCardExample() {
  return (
    <HoverCard>
      <HoverCardTrigger>More information</HoverCardTrigger>
      <HoverCardContent>Additional information.</HoverCardContent>
    </HoverCard>
  );
}
`,
  probe: {
    text: "More information",
  },
});
