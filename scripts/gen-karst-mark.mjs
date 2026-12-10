#!/usr/bin/env node
/**
 * Writes the animated Karst mark: `docs/assets/karst-logo.svg` (the mark alone) and
 * `docs/assets/karst-banner.svg` (the mark beside the wordmark from `karst-wordmark.svg`). The
 * geometry, the drawing and the breathing wave come from the catalog's `karst-mark/karst-mark.js`.
 *
 * Each SVG animates itself, without script, so it moves as an <img> (a README on GitHub included):
 * - rise-in (CSS): the layers grow up from the base and fade in, far first;
 * - breathing (SMIL <animate> on `d`): from 0.4 s, while rise-in still runs, the two far layers
 *   ease into the wave and loop it. Every keyframe has the same commands, so they interpolate;
 * - mist (CSS): after rise-in, two blurred bands drift through the valleys, clipped to the far
 *   layers' breathing shapes and faded at the mark's sides by a mask.
 * With `prefers-reduced-motion: reduce` the mark is still: CSS animations stop and a static copy of
 * each breathing layer replaces the SMIL one, which the media query cannot pause.
 *
 * Usage: node scripts/gen-karst-mark.mjs
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  BREATH_SECONDS,
  VIEW_BOX,
  breathed,
  markMarkup,
  ridge,
} from "../packages/catalog/src/karst-mark/karst-mark.js";

const ASSETS = fileURLToPath(new URL("../docs/assets/", import.meta.url));
const BREATH_FRAMES = 12;

function layerMarkup({ fill, points, breathes }, index, prefix) {
  const rest = ridge(points);
  if (breathes !== true) return `<g class="L L${index + 1}"><path fill="${fill}" d="${rest}"/></g>`;
  const frames = Array.from({ length: BREATH_FRAMES + 1 }, (_, k) =>
    ridge(breathed(points, index, k / BREATH_FRAMES, 1)),
  );
  const easeIn = `b${index}`;
  return (
    `<g class="L L${index + 1}">` +
    `<path class="still" fill="${fill}" d="${rest}"/>` +
    `<path id="${prefix}p${index + 1}" class="breathe" fill="${fill}" d="${rest}">` +
    `<animate id="${easeIn}" attributeName="d" begin="0.4s" dur="1.4s" fill="freeze" ` +
    `calcMode="spline" keyTimes="0;1" keySplines=".4 0 .6 1" values="${rest};${frames[0]}"/>` +
    `<animate attributeName="d" begin="${easeIn}.end" dur="${BREATH_SECONDS}s" ` +
    `repeatCount="indefinite" values="${frames.join(";")}"/>` +
    `</path></g>`
  );
}

const STYLE =
  "<style>\n" +
  "  .L { animation: rise .85s cubic-bezier(.2,.8,.2,1) both; transform-box: fill-box; transform-origin: 50% 100%; }\n" +
  "  .L2 { animation-delay: .09s; } .L3 { animation-delay: .18s; } .L4 { animation-delay: .27s; } .L5 { animation-delay: .36s; }\n" +
  "  @keyframes rise { from { transform: scaleY(.6); opacity: 0; } 60% { opacity: 1; } to { transform: scaleY(1); } }\n" +
  "  .band { fill: #ffffff; opacity: .6; animation: drift 6s linear 1.1s infinite; }\n" +
  "  .band2 { animation-duration: 8s; animation-delay: 2.6s; }\n" +
  "  @keyframes drift { from { transform: translateX(0); } to { transform: translateX(360px); } }\n" +
  "  .still { display: none; }\n" +
  "  @media (prefers-reduced-motion: reduce) {\n" +
  "    .L, .band { animation: none; } .breathe, .band { display: none; } .still { display: inline; }\n" +
  "  }\n" +
  "</style>";

/** The mark on its 200 x 120 grid; `transform` places it in a larger drawing. */
const mark = (transform = "") => markMarkup({ transform, layer: layerMarkup });

const svg = (viewBox, width, height, body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${width}" height="${height}" role="img" aria-label="Karst">\n` +
  `<title>Karst</title>\n${STYLE}\n${body}\n</svg>\n`;

const wordmark = readFileSync(`${ASSETS}karst-wordmark.svg`, "utf8").match(
  /<path class="word"[^>]*\/>/u,
)?.[0];
if (wordmark === undefined) throw new Error("karst-wordmark.svg has no wordmark path");
const wordFill = readFileSync(`${ASSETS}karst-wordmark.svg`, "utf8").match(
  /\.word \{ fill: (#[0-9A-Fa-f]+); \}/u,
)?.[1];
if (wordFill === undefined) throw new Error("karst-wordmark.svg has no wordmark fill");

writeFileSync(`${ASSETS}karst-logo.svg`, svg(VIEW_BOX, 204, 124, mark()));
// The banner keeps the wordmark's coordinates: the mark, scaled by 5, fills x 140-1140, y 110-710.
writeFileSync(
  `${ASSETS}karst-banner.svg`,
  svg(
    "129.8 99.7 2298.3 627.9",
    512,
    140,
    `${mark("translate(140 110) scale(5)")}\n${wordmark.replace('class="word"', `fill="${wordFill}"`)}`,
  ),
);
