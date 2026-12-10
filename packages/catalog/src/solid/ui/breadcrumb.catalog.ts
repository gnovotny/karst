import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Breadcrumb: {
      description: "Accessible breadcrumb-navigation root.",
      guidance:
        "Compose a BreadcrumbList containing item, link, separator, and optional ellipsis parts.",
    },
    BreadcrumbEllipsis: {
      description: "Visual marker for omitted breadcrumb levels.",
      guidance: "Place inside a BreadcrumbItem where intermediate levels are collapsed.",
    },
    BreadcrumbItem: {
      description: "List item that groups one breadcrumb link or marker.",
      guidance: "Place inside BreadcrumbList.",
    },
    BreadcrumbLink: {
      description: "Navigable link in a breadcrumb trail.",
      guidance:
        "Place inside BreadcrumbItem; current-page state is exposed by the underlying breadcrumb primitive.",
    },
    BreadcrumbList: {
      description: "Ordered list that lays out breadcrumb items.",
      guidance: "Place inside Breadcrumb and populate it with BreadcrumbItem children.",
    },
    BreadcrumbSeparator: {
      description: "Separator between breadcrumb items.",
      guidance:
        "Place between item contents; it renders a chevron when no custom child is supplied.",
    },
  },
  family: {
    id: "family/breadcrumb",
    title: "Breadcrumb",
    root: "Breadcrumb",
    members: [
      {
        exportName: "Breadcrumb",
      },
      {
        exportName: "BreadcrumbList",
        ancestors: ["Breadcrumb"],
      },
      {
        exportName: "BreadcrumbItem",
        ancestors: ["Breadcrumb", "BreadcrumbList"],
      },
      {
        exportName: "BreadcrumbLink",
        ancestors: ["Breadcrumb", "BreadcrumbList", "BreadcrumbItem"],
      },
      {
        exportName: "BreadcrumbSeparator",
        ancestors: ["Breadcrumb", "BreadcrumbList"],
      },
      {
        exportName: "BreadcrumbEllipsis",
        ancestors: ["Breadcrumb", "BreadcrumbList", "BreadcrumbItem"],
      },
    ],
    description: "Accessible breadcrumb trail composed from an ordered list and item-level parts.",
    guidance:
      "Breadcrumb contains BreadcrumbList; list items hold links or ellipses, while separators are sibling parts between item levels.",
    section: "Layout and navigation",
    directoryOrder: 8,
  },
  example: `import { Breadcrumb, BreadcrumbList, BreadcrumbItem, BreadcrumbLink, BreadcrumbSeparator } from "karst/catalog";

export function BreadcrumbExample() {
  return (
    <Breadcrumb>
      <BreadcrumbList>
        <BreadcrumbItem><BreadcrumbLink href="/">Home</BreadcrumbLink></BreadcrumbItem>
        <BreadcrumbSeparator />
        <BreadcrumbItem><BreadcrumbLink current>Details</BreadcrumbLink></BreadcrumbItem>
      </BreadcrumbList>
    </Breadcrumb>
  );
}
`,
  probe: {
    text: "Home",
  },
});
