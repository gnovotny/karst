import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Tabs: {
      description: "Root for a set of selectable tabs and corresponding panels.",
      guidance:
        "Compose a TabsList with triggers, optional indicator, and sibling TabsContent panels under this root.",
    },
    TabsContent: {
      description: "Panel associated with one tab trigger.",
      guidance: "Place inside Tabs as a sibling of TabsList and use the matching tab identity.",
    },
    TabsIndicator: {
      description: "Animated selection pill for a tab list.",
      guidance: "TabsList already renders one; a call site does not add it.",
    },
    TabsList: {
      description: "Bar of tab triggers with a selection pill that slides to the selected tab.",
      guidance:
        "Place inside Tabs and populate it with TabsTrigger children; it sizes to its triggers.",
    },
    TabsTrigger: {
      description: "Control that selects its corresponding tab panel.",
      guidance: "Place inside TabsList and use the identity matching a TabsContent panel.",
    },
  },
  family: {
    id: "family/tabs",
    title: "Tabs",
    root: "Tabs",
    members: [
      {
        exportName: "Tabs",
      },
      {
        exportName: "TabsList",
        ancestors: ["Tabs"],
      },
      {
        exportName: "TabsTrigger",
        ancestors: ["Tabs", "TabsList"],
      },
      {
        exportName: "TabsIndicator",
        ancestors: ["Tabs", "TabsList"],
      },
      {
        exportName: "TabsContent",
        ancestors: ["Tabs"],
      },
    ],
    description:
      "Tabbed interface composed from a trigger bar with a sliding selection pill and matched content panels.",
    guidance:
      "Tabs owns selection. TabsList contains the triggers and draws the sliding pill itself; TabsContent panels are siblings under the root, share trigger identities, and fade in when selected.",
    section: "Layout and navigation",
    directoryOrder: 5,
  },
  example: `import { Tabs, TabsList, TabsTrigger, TabsContent } from "karst/catalog";

export function TabsExample() {
  return (
    <Tabs defaultValue="overview">
      <TabsList><TabsTrigger value="overview">Overview</TabsTrigger><TabsTrigger value="details">Details</TabsTrigger></TabsList>
      <TabsContent value="overview">Overview content</TabsContent><TabsContent value="details">Details content</TabsContent>
    </Tabs>
  );
}
`,
  probe: {
    text: "Overview content",
  },
});
