import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Resizable: {
      description: "Root for adjacent panels whose sizes can be adjusted by handles.",
      guidance: "Alternate ResizablePanel and ResizableHandle children under this root.",
    },
    ResizableHandle: {
      description: "Keyboard- and pointer-operable divider between resizable panels.",
      guidance: "Place between ResizablePanel siblings; an optional grip is visual only.",
    },
    ResizablePanel: {
      description: "One size-managed region in a resizable layout.",
      guidance: "Place inside Resizable on either side of a ResizableHandle.",
    },
  },
  family: {
    id: "family/resizable",
    title: "Resizable",
    root: "Resizable",
    members: [
      {
        exportName: "Resizable",
      },
      {
        exportName: "ResizablePanel",
        ancestors: ["Resizable"],
      },
      {
        exportName: "ResizableHandle",
        ancestors: ["Resizable"],
      },
    ],
    description: "Adjustable split layout composed from panels and the handles between them.",
    guidance:
      "Resizable owns orientation and sizes. Alternate ResizablePanel and ResizableHandle children in document order.",
    section: "Layout and navigation",
    directoryOrder: 13,
  },
  example: `import { Resizable, ResizablePanel, ResizableHandle } from "karst/catalog";

export function ResizableExample() {
  return (
    <Resizable orientation="horizontal" class="h-40">
      <ResizablePanel>First panel</ResizablePanel><ResizableHandle /><ResizablePanel>Second panel</ResizablePanel>
    </Resizable>
  );
}
`,
  probe: {
    text: "First panel",
  },
});
