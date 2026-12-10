// scripts/catalog-theme-look.test.mjs — a catalog theme's look in words: known swatches name as a
// person would, fonts and corners classify, and a whole line reads as the generator writes it.
import assert from "node:assert/strict";

import {
  catalogThemeLook,
  colorName,
  cornerWord,
  fontPhrase,
  hexOf,
} from "./catalog-theme-look.mts";

// Known swatches from the presets, one per vocabulary word or rule.
for (const [value, name] of [
  ["#ffffff", "white"],
  ["#f9f9f9", "white"],
  ["#eeeeee", "off-white"],
  ["#cccccc", "light gray"],
  ["#737373", "gray"],
  ["#404040", "dark gray"],
  ["#171717", "near-black"],
  ["oklch(0.145 0 0)", "near-black"],
  ["#fffbe6", "cream"],
  ["#f6e6ee", "pale pink-gray"],
  ["#0f172a", "deep navy"],
  ["#3b82f6", "blue"],
  ["#1e9df1", "sky-blue"],
  ["#3a5ba0", "blue"],
  ["#7033ff", "violet"],
  ["#ff00c8", "pink"],
  ["#d33682", "pink"],
  ["#b71c1c", "red"],
  ["#ef4444", "red"],
  ["#e05d38", "orange"],
  ["#a37764", "brown"],
  ["#644a40", "brown"],
  ["#f59e0b", "bright amber"],
  ["#ffff00", "bright yellow"],
  ["#c39e88", "brown"],
  ["#ff99cc", "light pink"],
  ["#2d2521", "dark warm-gray"],
  ["#f7c873", "light golden"],
  ["#e4d7b0", "light beige"],
  ["#8d9d4f", "olive"],
  ["#2e7d32", "green"],
  ["#06858e", "teal"],
  ["#6366f1", "violet"],
  ["#ffc0cb", "light pink"],
])
  assert.equal(colorName(value), name, `${value} names ${name}`);

assert.equal(hexOf("#3A5BA0"), "#3a5ba0");
assert.equal(hexOf("oklch(1 0 0)"), "#ffffff");
assert.equal(hexOf("oklch(0 0 0)"), "#000000");

assert.equal(fontPhrase("Libre Baskerville, serif"), "serif text (Libre Baskerville)");
assert.equal(fontPhrase("Geist Mono, ui-monospace, monospace"), "mono text (Geist Mono)");
assert.equal(fontPhrase("Inter, sans-serif"), "sans text (Inter)");
assert.equal(
  fontPhrase("ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif"),
  "sans text (system font)",
);

for (const [radius, word] of [
  ["0px", "sharp corners"],
  ["0rem", "sharp corners"],
  ["0.25rem", "sharp corners"],
  ["0.5rem", "medium corners"],
  ["0.625rem", "medium corners"],
  ["0.75rem", "rounded corners"],
  ["1.4rem", "rounded corners"],
  ["12px", "rounded corners"],
])
  assert.equal(cornerWord(radius), word, `${radius} is ${word}`);

// A neutral secondary or accent is left out; two equal names share one phrase.
const light = {
  background: "#ffffff",
  primary: "#3a5ba0",
  secondary: "#f7c873",
  accent: "#6ea3c1",
  "font-sans": "Libre Baskerville, serif",
  radius: "0.5rem",
};
const dark = { background: "#1a2238", primary: "#ffe066" };
assert.equal(
  catalogThemeLook({ id: "starry-night", label: "Starry Night", light, dark }),
  "`starry-night`: white page, blue primary (#3a5ba0), light golden secondary, sky-blue accent; serif text (Libre Baskerville); medium corners. Dark: deep navy page, bright golden primary.",
);
assert.equal(
  catalogThemeLook({
    id: "t",
    label: "T",
    light: { ...light, secondary: "#f3f4f6", accent: "#eeeeee" },
    dark,
  }),
  "`t`: white page, blue primary (#3a5ba0); serif text (Libre Baskerville); medium corners. Dark: deep navy page, bright golden primary.",
);
assert.equal(
  catalogThemeLook({
    id: "t",
    label: "T",
    light: { ...light, secondary: "#6ea3c1" },
    dark,
  }),
  "`t`: white page, blue primary (#3a5ba0), sky-blue secondary and accent; serif text (Libre Baskerville); medium corners. Dark: deep navy page, bright golden primary.",
);
console.log("catalog-theme-look: ok");
