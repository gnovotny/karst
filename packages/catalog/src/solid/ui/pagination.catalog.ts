import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Pagination: {
      description: "Root for navigating a finite sequence of pages.",
      guidance:
        "Compose previous/next controls with PaginationItems, whose rendered sequence contains page items and ellipses.",
    },
    PaginationEllipsis: {
      description: "Marker for a skipped range in pagination.",
      guidance: "Render through PaginationItems where the primitive reports an ellipsis position.",
    },
    PaginationItem: {
      description: "Control for one numbered page; the current page shows as an outlined square.",
      guidance:
        "Render through PaginationItems and bind the page identity required by the TypeScript API.",
    },
    PaginationItems: {
      description: "Renderer for the pagination root's computed item sequence.",
      guidance:
        "Place inside Pagination and render PaginationItem or PaginationEllipsis from each supplied item.",
    },
    PaginationNext: {
      description: "Control that advances to the next page.",
      guidance: "Place inside Pagination; default content includes a Next label and chevron.",
    },
    PaginationPrevious: {
      description: "Control that moves to the previous page.",
      guidance: "Place inside Pagination; default content includes a Previous label and chevron.",
    },
  },
  family: {
    id: "family/pagination",
    title: "Pagination",
    root: "Pagination",
    members: [
      {
        exportName: "Pagination",
      },
      {
        exportName: "PaginationPrevious",
        ancestors: ["Pagination"],
      },
      {
        exportName: "PaginationItems",
        ancestors: ["Pagination"],
      },
      {
        exportName: "PaginationItem",
        ancestors: ["Pagination", "PaginationItems"],
      },
      {
        exportName: "PaginationEllipsis",
        ancestors: ["Pagination", "PaginationItems"],
      },
      {
        exportName: "PaginationNext",
        ancestors: ["Pagination"],
      },
    ],
    description:
      "Page navigation composed from previous and next controls plus a computed sequence of page items and ellipses.",
    guidance:
      "Pagination owns page state. PaginationItems supplies the computed sequence rendered as PaginationItem or PaginationEllipsis parts.",
    section: "Layout and navigation",
    directoryOrder: 9,
  },
  example: `import { Pagination, PaginationItem, PaginationItems, PaginationEllipsis, PaginationPrevious, PaginationNext } from "karst/catalog";

export function PaginationExample() {
  return (
    <Pagination count={5}
      itemComponent={props => <PaginationItem page={props.page}>{props.page}</PaginationItem>}
      ellipsisComponent={() => <PaginationEllipsis />}
    >
      <PaginationPrevious /><PaginationItems /><PaginationNext />
    </Pagination>
  );
}
`,
  probe: {
    selector: "nav",
  },
});
