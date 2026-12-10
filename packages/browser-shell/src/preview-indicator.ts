/**
 * Where the stream indicator points for an installed preview's focus (follow the stream): the
 * element the step's newest bytes render, found in the app mount by the sites each registered
 * element renders for (`PageObservationRuntime.sitesOf`, which answers a preview's pending output
 * too).
 *
 * `focus.site` names that element's site and its enclosing sites in the focus file's component,
 * innermost first. The first rendered element of the innermost site that renders is the target: an
 * element not in the DOM yet (inside a closed `Show`) gives way to its nearest rendered ancestor.
 * With none, and for a step without a site, the target is the focus file's first rendered element,
 * the outermost element of its component's mount. A page that renders nothing of the focus file
 * has nothing to point at. The tooltip names the component `site` names, else the component of the
 * element marked.
 */
import type { AuthoredSiteRef } from "@karst/atlas";

import type { PreviewFocusV1 } from "./preview-focus";

export interface PreviewIndicatorTargetV1 {
  readonly element: Element;
  /** The tooltip, "Writing Dashboard · src/crm-dashboard.tsx"; without a component, "Writing <path>". */
  readonly label: string;
  /** `element` renders a site of `focus.site`; false for the focus file's first element. */
  readonly site: boolean;
}

/** The module-scope declaration an element site is written in, or undefined. */
const componentOf = (site: AuthoredSiteRef, path: string): string | undefined =>
  site.container.kind === "declaration" &&
  site.container.declaration.scope === "module" &&
  site.container.declaration.modulePath === path
    ? site.container.declaration.localName
    : undefined;

const modulePathOf = (site: AuthoredSiteRef): string =>
  site.container.kind === "module"
    ? site.container.modulePath
    : site.container.declaration.modulePath;

/** The element the stream indicator points at for `focus` under `mount`, and its tooltip. */
export function previewIndicatorTargetV1(
  sitesOf: (node: Node) => readonly AuthoredSiteRef[],
  mount: Element,
  focus: PreviewFocusV1,
): PreviewIndicatorTargetV1 | undefined {
  const { path, site } = focus;
  let best: { readonly rank: number; readonly element: Element } | undefined;
  let first: { readonly element: Element; readonly component: string | undefined } | undefined;
  const walker = mount.ownerDocument.createTreeWalker(mount, 1 /* NodeFilter.SHOW_ELEMENT */);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const element = node as Element;
    let rank: number | undefined;
    let ofFile: AuthoredSiteRef | undefined;
    for (const at of sitesOf(element)) {
      if (modulePathOf(at) !== path) continue;
      ofFile ??= at;
      if (site === undefined || componentOf(at, path) !== site.component) continue;
      const index = site.ids.indexOf(at.siteId);
      if (index >= 0 && (rank === undefined || index < rank)) rank = index;
    }
    if (ofFile === undefined) continue;
    // A hidden element has no box to point at.
    const improves = first === undefined || (rank !== undefined && (best?.rank ?? Infinity) > rank);
    if (!improves || element.getClientRects().length === 0) continue;
    first ??= { element, component: componentOf(ofFile, path) };
    if (rank !== undefined) best = { rank, element };
    // Nothing later can do better: the innermost site, or without a site the first element.
    if (rank === 0 || site === undefined) break;
  }
  if (first === undefined) return undefined;
  // The component being written, also when the mark fell back to the file's first element.
  const component = site?.component ?? first.component;
  return {
    element: best?.element ?? first.element,
    site: best !== undefined,
    label: component === undefined ? `Writing ${path}` : `Writing ${component} · ${path}`,
  };
}
