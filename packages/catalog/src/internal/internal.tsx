// `@karst/catalog/internal`: what Karst's own surfaces share (Helm, the browser launcher's view)
// that is not part of the public catalog an application builds from. Constants and plain SVG
// components only, with no state: Helm's bundle and the launcher view's each copy this module
// (`CATALOG_DATA_SOURCE` in `assemble-release.mjs`, `BUNDLED_ENTRIES` in `page-view-build.ts`).
import type { JSX } from "@solidjs/web";

import { GITHUB_MARK_PATH } from "./constants";

export { GITHUB_MARK_PATH, KARST_SOURCE_URL } from "./constants";

/** GitHub's mark in `currentColor`; Lucide ships no brand icons. Decorative: hidden from assistive technology. */
export function GithubIcon(props: { readonly class?: string }): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" class={props.class} aria-hidden="true">
      <path fill="currentColor" d={GITHUB_MARK_PATH} />
    </svg>
  );
}
