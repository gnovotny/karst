/** Menu labels of a project's pages: a list page's heading, else the page's path. */
import { pluralLabel } from "@karst/catalog/readable-label";
import {
  declarationNameV1,
  instanceMetadataV1,
  instanceRecordFromNodeV1,
  moduleStatements,
  type RoutingConfigurationV1,
} from "@karst/nf-core";
import { Instance } from "@karst/nf-core/nodes";
import type { NormFile } from "@karst/nf-transform";
import {
  nfFileRoutePageRowsV1,
  nfRouteOfComponentV1,
  routeLinkFreeLabelV1,
  routeLinkLabelV1,
  routeMatchPathV1,
} from "@karst/nf-transform/nf-operations";

const literalText = (fill: unknown): string | undefined => {
  const { kind, value } = (fill ?? {}) as { readonly kind?: unknown; readonly value?: unknown };
  return kind === "literal" && typeof value === "string" && value.trim() !== "" ? value : undefined;
};

/**
 * A CollectionPage's heading by its fills: its literal `title`, else its literal collection's
 * plural label (`pluralLabel`), as the page renders it; undefined for neither.
 */
export function collectionPageLabelV1(
  fills: Readonly<Record<string, unknown>>,
): string | undefined {
  const collection = literalText(fills.collection);
  return (
    literalText(fills.title) ?? (collection === undefined ? undefined : pluralLabel(collection))
  );
}

/**
 * `links` with labels no two of them, and none of `taken` (the labels of the menu's items, which
 * keep theirs), share: a menu of two equal links does not tell them apart. A label another of
 * `links` has too reads as the path, for each of them: lists of one collection at /tasks and
 * /board, both "Tasks" by heading, read Tasks and Board. Then each label in order is made free of
 * `taken` and the labels before it (`routeLinkFreeLabelV1`): with /board already "Tasks", a new
 * /tasks reads "Tasks 2".
 */
export function distinctLinkLabelsV1<
  Link extends { readonly label: string; readonly href: string },
>(links: readonly Link[], taken: Iterable<string> = []): Link[] {
  const used = new Set(taken);
  const counts = new Map<string, number>();
  for (const { label } of links) counts.set(label, (counts.get(label) ?? 0) + 1);
  return links.map((link) => {
    const label = routeLinkFreeLabelV1(
      link.href,
      counts.get(link.label)! > 1 ? undefined : link.label,
      used,
    );
    used.add(label);
    return label === link.label ? link : { ...link, label };
  });
}

/**
 * The menu label of each page of `files` by full path: a static page whose component is a
 * CollectionPage instance's root reads as its heading (`collectionPageLabelV1`), any other page
 * as its path (`routeLinkLabelV1`). Under file pages (`routing`) a page file holding the
 * instance's root is that page. The instances are read on the first call. A menu makes the labels
 * it takes distinct (`distinctLinkLabelsV1`).
 */
export function pageLinkLabelsV1(
  files: readonly NormFile[],
  routing: RoutingConfigurationV1 | undefined,
): (fullPath: string) => string {
  let labels: ReadonlyMap<string, string> | undefined;
  return (fullPath) => {
    labels ??= collectionPageLabels(files, routing);
    return labels.get(routeMatchPathV1(fullPath)) ?? routeLinkLabelV1(fullPath);
  };
}

function collectionPageLabels(
  files: readonly NormFile[],
  routing: RoutingConfigurationV1 | undefined,
): ReadonlyMap<string, string> {
  const pages =
    routing?.pages === "files"
      ? new Map(
          nfFileRoutePageRowsV1(files, routing).flatMap((row) =>
            row.role === "page" ? [[row.file, row.fullPath] as const] : [],
          ),
        )
      : undefined;
  const labels = new Map<string, string>();
  for (const file of files)
    for (const statement of moduleStatements(file.nf)) {
      const marker = instanceMetadataV1(statement);
      if (marker === undefined || !Instance.is(marker)) continue;
      if (Instance.item(marker) !== "library:CollectionPage") continue;
      let label: string | undefined;
      try {
        label = collectionPageLabelV1(instanceRecordFromNodeV1(marker).fills);
      } catch {
        // A malformed record labels nothing; the gate reports it.
        continue;
      }
      const name = declarationNameV1(statement);
      const fullPath =
        pages === undefined
          ? name === undefined
            ? undefined
            : nfRouteOfComponentV1(files, { path: file.path, name })?.fullPath
          : pages.get(file.path);
      if (label !== undefined && fullPath !== undefined && !/\/[:*]/u.test(fullPath))
        labels.set(routeMatchPathV1(fullPath), label);
    }
  return labels;
}
