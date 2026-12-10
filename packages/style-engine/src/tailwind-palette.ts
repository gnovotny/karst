/** The pinned Tailwind default palette's values, read once from its pinned `tailwindcss/theme.css`. */
import { PINNED_TAILWIND_ASSETS } from "./tailwind-assets.gen.js";

let palette: ReadonlyMap<string, string> | undefined;

/** The color of a default palette step (`red-500` → `oklch(63.7% 0.237 25.331)`), or undefined. */
export function tailwindPaletteColorV1(step: string): string | undefined {
  palette ??= new Map(
    [
      ...new TextDecoder()
        .decode(PINNED_TAILWIND_ASSETS["tailwindcss/theme.css"].bytes)
        .matchAll(/--color-([a-z]+-\d+):\s*([^;]+);/gu),
    ].map((match) => [match[1]!, match[2]!.trim()]),
  );
  return palette.get(step);
}
