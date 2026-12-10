export function routeFullPathV1(parent: string, path: string): string {
  return `/${[parent, path]
    .flatMap((part) => part.split("/"))
    .filter(Boolean)
    .join("/")}`;
}

/**
 * The parameter of a full path that may carry `info.record`: its only parameter, a required
 * `:name` segment, which addresses the record (`id`, or a unique text field such as `slug`, which
 * admission checks). `/people/:id` gives `id` and `/recipes/:slug` gives `slug`;
 * `/orgs/:org/people/:id`, `/people/:id?`, `/people/*rest` and `/people` give undefined.
 */
export function routeRecordParamV1(fullPath: string): string | undefined {
  const params = fullPath.split("/").filter((segment) => /^[:*]/u.test(segment));
  return params.length === 1 && /^:[^?*]+$/u.test(params[0]!) ? params[0]!.slice(1) : undefined;
}

/** A menu label from a page's full path: `/` is Home, `/task-2` is Task 2, `/docs/intro` is Docs Intro. */
export function routeLinkLabelV1(fullPath: string): string {
  const words = fullPath
    .split(/[/_-]+/u)
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1));
  return words.length === 0 ? "Home" : words.join(" ");
}

/**
 * A menu label for `href` that `taken` (the menu's labels) does not hold, since a menu of two equal
 * links does not tell them apart: `label`, else the path label (`routeLinkLabelV1`), else the path
 * label numbered from 2. With /board already "Tasks", a new /tasks list reads "Tasks 2".
 */
export function routeLinkFreeLabelV1(
  href: string,
  label: string | undefined,
  taken: ReadonlySet<string>,
): string {
  if (label !== undefined && !taken.has(label)) return label;
  const path = routeLinkLabelV1(href);
  let free = path;
  for (let number = 2; taken.has(free); number += 1) free = `${path} ${number}`;
  return free;
}

/** Router matches static segments case-insensitively; parameter names only bind values. */
export function routeMatchPathV1(fullPath: string): string {
  return fullPath
    .split("/")
    .map((segment) =>
      segment
        .replace(/^:[^?*]+([?*]?)$/u, ":$1")
        .replace(/^\*.+$/u, "*")
        .toLowerCase(),
    )
    .join("/");
}

/** Required params of a full path, in order; optional `:x?` and splat `*rest` segments excluded. */
export function routeRequiredParamsV1(fullPath: string): string[] {
  return [
    ...new Set(
      fullPath
        .split("/")
        .filter((segment) => /^:[^?*]+$/u.test(segment))
        .map((segment) => segment.slice(1)),
    ),
  ];
}
