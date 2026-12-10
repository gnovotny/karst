import { createEffect, createSignal, untrack, type Accessor } from "solid-js";

import EmblaCarousel, { type EmblaCarouselType, type EmblaOptionsType } from "embla-carousel";

/**
 * Options compare key by key with `Object.is`. Catalog callers pass primitive options only, so this
 * stands in for embla-carousel-reactive-utils' `areOptionsEqual` without its breakpoint and
 * function-source comparisons.
 */
export function sameEmblaOptions(left: EmblaLiveOptions, right: EmblaLiveOptions): boolean {
  const keys = Object.keys(left) as (keyof EmblaLiveOptions)[];
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.is(left[key], right[key]))
  );
}

/** Options that reinitialize a live instance; `startIndex` applies only when an instance is created. */
export type EmblaLiveOptions = Omit<EmblaOptionsType, "startIndex">;

/**
 * Solid 2 binding for embla-carousel core. The returned ref sets the viewport node; each node gets
 * one instance, created at `startIndex` and destroyed on node change and disposal. Changed options
 * reinitialize the live instance, which keeps its selected snap.
 */
export function createEmblaCarousel(
  options: Accessor<EmblaLiveOptions>,
  startIndex: Accessor<number> = () => 0,
): readonly [ref: (node: HTMLElement) => void, api: Accessor<EmblaCarouselType | undefined>] {
  const [node, setNode] = createSignal<HTMLElement>();
  const [api, setApi] = createSignal<EmblaCarouselType>();
  createEffect(node, (root) => {
    if (root === undefined) return;
    const instance = untrack(() => EmblaCarousel(root, { ...options(), startIndex: startIndex() }));
    setApi(instance);
    return () => {
      instance.destroy();
      setApi(undefined);
    };
  });
  createEffect(options, (next, previous) => {
    if (previous !== undefined && !sameEmblaOptions(previous, next)) untrack(api)?.reInit(next);
  });
  return [setNode, api];
}
