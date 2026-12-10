import type { ClassValue } from "clsx";
import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function clamp(val: number, min: number, max: number) {
  return val > max ? max : val < min ? min : val;
}

export function toggleValue<T>(array: T[], value: T): T[] {
  return array.includes(value) ? array.filter((item) => item !== value) : [...array, value];
}

/**
 * Spread on portalled popup content (Select, Popover, menus). A modal Dialog sets `aria-hidden`
 * on every node later added outside it, including a popup opened from inside it, which hides the
 * popup from assistive technology; Kobalte's hide-outside exempts `[data-kb-top-layer]`.
 */
export const TOP_LAYER = { "data-kb-top-layer": "" } as const;
