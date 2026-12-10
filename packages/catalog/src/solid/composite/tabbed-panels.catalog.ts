import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    TabbedPanels: {
      description: "Tabs whose triggers and identities come from their TabPanel children.",
      guidance:
        "Place TabPanel children directly inside TabbedPanels, in display order. Each panel supplies its label and content; the root creates the corresponding triggers. Selection follows panel identity, so duplicate labels are supported.",
    },
    TabPanel: {
      description: "One labeled panel in a TabbedPanels layout.",
      guidance:
        "Place directly inside TabbedPanels. Set label to the tab text and pass panel content as children. Content is shown only while this panel is selected.",
    },
  },
  family: {
    id: "family/tabbed-panels",
    title: "Tabbed Panels",
    root: "TabbedPanels",
    members: [
      { exportName: "TabbedPanels" },
      { exportName: "TabPanel", ancestors: ["TabbedPanels"] },
    ],
    description: "Labeled child panels arranged into one tabbed view.",
    guidance:
      "TabbedPanels creates one trigger per direct TabPanel child in source order. TabPanel owns its label and content; labels do not define identity.",
    section: "Layout and navigation",
    directoryOrder: 3,
  },
  example: `import { TabbedPanels, TabPanel } from "karst/catalog";

export function TabbedPanelsExample() {
  return (
    <TabbedPanels>
      <TabPanel label="Overview"><p>Overview content</p></TabPanel>
      <TabPanel label="Details"><p>Details content</p></TabPanel>
    </TabbedPanels>
  );
}
`,
  probe: { text: "Overview content" },
});
