// `@karst/catalog/icons`: the icons Helm and `@karst/chat` draw. Lucide's are generated
// (`icons.gen.tsx`, `scripts/gen-lucide-icons.mjs`); the Karst hills are drawn here. Nothing here
// keeps state, so the release lets Helm's and chat's bundles copy this module.
import type { JSX } from "@solidjs/web";

export * from "./icons.gen";

/** The favicon's three hills, back to front (`docs/assets/favicon/reflection-layered.svg`). */
const HILLS = [
  "M17 20c1.5-2.5 3-4.5 4-6 1.2-2 1.8-5 4.5-5 2 0 2.5 2.5 3 4.5.3 1.5.5 3.5.5 6.5z",
  "M8.5 20c1.5-2 2.5-4.5 3.2-7C12.8 9 14 6 17 6s4 6.5 5 6.5c1.5 0 2.5 3.5 3 7.5z",
  "M3 20C3 15 5 10 8 10c2.5 0 2.5 4 3.5 4 1.5 0 3 3 4.5 6z",
] as const;

/**
 * The favicon's three hills without its tile or reflection, at three opacities of `currentColor`,
 * for icon sizes where `KarstMark` (`karst-mark/solid`) is too detailed: Helm's launcher
 * (`helm-chrome.tsx`). It holds no state, so Helm's bundle may copy it.
 * Decorative: hidden from assistive technology.
 */
export function KarstHillsIcon(props: { readonly class?: string }): JSX.Element {
  return (
    <svg viewBox="2 5 28 15" class={props.class} aria-hidden="true">
      <path fill="currentColor" opacity="0.45" d={HILLS[0]} />
      <path fill="currentColor" opacity="0.7" d={HILLS[1]} />
      <path fill="currentColor" d={HILLS[2]} />
    </svg>
  );
}

/** The hills' opacities of `currentColor`, back to front, as `KarstHillsIcon` draws them. */
const HILL_OPACITIES = [0.45, 0.7, 1] as const;

/**
 * The favicon's hills and their reflection (below, at 35 %) without its tile, in `currentColor` at
 * `KarstHillsIcon`'s opacities, so it reads like the icons beside it: Helm's Karst connect tab
 * (`connect-provider.tsx`). Decorative: hidden from assistive technology.
 */
export function KarstFaviconIcon(props: { readonly class?: string }): JSX.Element {
  const hills = (): JSX.Element[] =>
    HILLS.map((d, index) => <path fill="currentColor" opacity={HILL_OPACITIES[index]} d={d} />);
  return (
    <svg viewBox="2 3 28 28" class={props.class} aria-hidden="true">
      {hills()}
      <g opacity="0.35" transform="matrix(1 0 0 -.4 0 30)">
        {hills()}
      </g>
    </svg>
  );
}
