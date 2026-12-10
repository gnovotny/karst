/**
 * The Karst mark's geometry and motion. `scripts/gen-karst-mark.mjs` builds the animated SVG files
 * from it; a page draws and moves a live mark with `animateMark`, and Solid UI with `KarstMark`
 * (`./karst-mark-solid.tsx`). The browser runtime's launcher serves this file as is, so it is plain
 * JavaScript that imports nothing (types: `karst-mark.d.ts`).
 *
 * The mark is five stacked hill layers on a 200 x 120 grid, back to front. Each layer is a ridge:
 * Catmull-Rom curves through its points, closed by a line from its last point to its first. At
 * each side a layer ends in a round lobe, traced from the source drawing; a front lobe, larger and
 * lower, covers the layers behind, so a back layer shows only above it. Where a back layer's outline
 * runs along a front layer's edge it sits 1.2 units inside it instead, so each visible edge is drawn
 * by one layer: two layers sharing an edge would blend the back layer's colour into its anti-aliased
 * pixels, a light line along the edge. The front layer alone draws the base, flat at y 120.
 *
 * Breathing sways the two far layers' peaks: a wave runs along the ridge, moving high points up to
 * 3 units sideways and 1.8 up, so peaks lean. Every moment keeps the same points, so the path
 * commands stay the same and frames interpolate.
 */

/** Back to front. Points run left to right: up the left lobe from the base, along the ridge, down the right lobe. */
// prettier-ignore
export const LAYERS = [
  {
    fill: "#74C4B0",
    breathes: true,
    points: [
      [24, 119.9], [21.3, 119.9], [18.9, 119.6], [16.3, 119], [13.9, 118.1], [11.6, 117], [9.4, 115.6], [7.4, 114.1], [5.6, 112.4],
      [3.9, 110.5], [2.5, 108.3], [1.4, 106], [0.7, 103.6], [0.2, 101.1], [0.1, 98.5], [0.5, 95.8], [0.1, 93.3], [-0.2, 90.6],
      [0.1, 88], [0.9, 85.5], [1.8, 82.9], [1.7, 80.1], [1.8, 77.3], [2.4, 74.5], [3.4, 72], [4.8, 69.6], [6.3, 67.2],
      [7.9, 65.3], [9.7, 63.4], [11.6, 61.3], [13.6, 59.1], [15.4, 56.8], [17, 54.6], [18.3, 52.4], [19.8, 49.9], [21, 47.6],
      [22.3, 44.9], [23.7, 41.6], [24.8, 38.6], [26, 35.4], [27.2, 32.5], [28.6, 30], [30, 27.9], [32.1, 25.7], [34.9, 24.3],
      [40, 27], [44, 34], [49, 42], [56, 49], [64, 50], [72, 46], [78, 38], [82, 28], [86, 16],
      [91, 6], [97, 1], [103, 2], [108, 10], [112, 22], [116, 32], [121, 40], [130, 44], [140, 42],
      [150, 36], [158, 25], [164, 14], [170, 7], [175, 8], [178, 16], [176, 28], [176, 40], [178.1, 47.1],
      [179.3, 49.6], [180.9, 52.1], [182.6, 54.5], [184.3, 56.4], [186.2, 58.5], [188, 60.3], [190, 62.2], [191.8, 64.2], [193.5, 66.2],
      [195, 68.3], [196.4, 70.7], [197.5, 73.4], [198.1, 76.1], [198.3, 78.7], [197.8, 82], [198.6, 84.3], [199.1, 87], [198.9, 89.5],
      [199.7, 91.6], [199.6, 94.2], [199.3, 96.8], [198.7, 99.3], [197.9, 101.8], [196.7, 104.2], [195.4, 106.5], [193.9, 108.5], [192.2, 110.5],
      [190.4, 112.3], [188.4, 113.9], [186.3, 115.4], [184, 116.7], [181.7, 117.8], [179.3, 118.7], [176.9, 119.4],
    ],
  },
  {
    fill: "#30AE9C",
    breathes: true,
    points: [
      [24, 118.7], [21.5, 118.7], [19.2, 118.4], [16.8, 117.9], [14.5, 117.1], [12.3, 116], [10.2, 114.7], [8.3, 113.3], [6.6, 111.7],
      [5, 109.9], [3.6, 107.9], [2.6, 105.7], [1.9, 103.4], [1.4, 101], [1.3, 98.6], [1.7, 96], [1.3, 93.6], [0.9, 91],
      [1.2, 88.5], [1.9, 86.1], [2.9, 83.7], [4.4, 81.6], [6.1, 79.6], [7.9, 78], [10.2, 76.6], [12.4, 75.7], [13.6, 72.6],
      [15.5, 70.7], [17.5, 69.2], [22, 67], [30, 58], [36, 46], [40, 37], [44, 32], [48, 31], [51, 33],
      [53, 40], [54, 50], [57, 58], [63, 63], [72, 62], [82, 66], [95, 70], [108, 67], [115, 58],
      [119, 46], [123, 37], [128, 34], [132, 36], [136, 44], [140, 54], [146, 62], [156, 66], [168, 68],
      [178.8, 69.3], [181.5, 69.2], [184.2, 69.4], [186.7, 70], [189.3, 71.1], [191.5, 72.4], [193.5, 74], [195.4, 76], [197, 78.1],
      [198.4, 80.4], [199.4, 82.9], [199.9, 85.5], [200.1, 88.1], [198.7, 91.2], [198.4, 93.7], [198.3, 96.2], [197.7, 98.6], [197, 100.9],
      [196, 103.1], [194.8, 105.2], [193.5, 107.1], [192, 109], [190.2, 110.7], [188.5, 112.3], [186.7, 113.7], [184.6, 115], [182.5, 116.1],
      [180.3, 117], [178, 117.8],
    ],
  },
  {
    fill: "#169E8B",
    points: [
      [24, 119.9], [21.3, 119.9], [18.9, 119.6], [16.3, 119], [13.9, 118.1], [11.6, 117], [9.4, 115.6], [7.4, 114.1], [5.6, 112.4],
      [3.9, 110.5], [2.5, 108.3], [1.4, 106], [0.7, 103.6], [0.2, 101.1], [0.1, 98.5], [0.5, 95.8], [0.1, 93.3], [-0.2, 90.6],
      [0.1, 88], [0.9, 85.5], [2, 83], [3.5, 80.8], [5.3, 78.7], [7.4, 77], [9.6, 75.6], [12, 74.6], [14.5, 74.1],
      [16.9, 73.9], [19.6, 74.2], [22.2, 74.9], [24.6, 75.9], [27, 77.1], [29.4, 78.4], [31.7, 79.5], [36, 80], [46, 76],
      [55, 66], [62, 57], [68, 52], [73, 53], [78, 58], [84, 66], [92, 72], [104, 73], [116, 72],
      [124, 76], [134, 78], [144, 73], [151, 62], [156, 57], [160.1, 55.8], [162.7, 55.8], [165.5, 56.8], [167.8, 58.8],
      [169.7, 61.3], [171, 63.4], [172.6, 66.3], [174, 68.8], [175.4, 71.3], [176.9, 73.5], [178.7, 75.5], [181.3, 75.4], [183.9, 75.5],
      [186.4, 76], [189, 76.8], [191.4, 78.1], [193.7, 79.8], [195.5, 81.6], [197.1, 83.8], [198.3, 86], [199, 88.4], [199.5, 90.9],
      [199.6, 93.4], [199.5, 96], [198.9, 98.5], [198.2, 101], [197.2, 103.3], [196, 105.5], [194.6, 107.6], [193, 109.6], [191.2, 111.4],
      [189.4, 113.1], [187.4, 114.6], [185.2, 116], [183, 117.2], [180.6, 118.2], [178.1, 119],
    ],
  },
  {
    fill: "#008D7A",
    points: [
      [24, 118.7], [21.5, 118.7], [19.2, 118.4], [16.8, 117.9], [14.5, 117.1], [12.3, 116], [10.2, 114.7], [8.3, 113.3], [6.6, 111.7],
      [5, 109.9], [3.6, 107.9], [2.6, 105.7], [1.9, 103.4], [1.4, 101], [1.3, 98.6], [1.7, 96], [2.3, 93.7], [3.3, 91.5],
      [4.7, 89.5], [6.4, 87.7], [8.3, 86.1], [10.4, 84.9], [12.8, 84], [15.2, 83.4], [17.5, 83], [19.9, 83], [22.2, 83.1],
      [24.6, 83.4], [26.9, 84], [29, 84.7], [31.4, 85.7], [36, 86], [48, 87], [60, 87], [72, 83], [82, 79],
      [90, 77], [98, 78], [106, 83], [114, 90], [122, 91], [134, 88], [146, 89], [156, 87], [165.8, 82.2],
      [168, 80.8], [169.9, 79.7], [172.2, 78.6], [174.6, 77.6], [176.9, 77.1], [179.3, 76.7], [181.9, 76.7], [184.5, 76.8], [186.9, 77.3],
      [189.2, 78.2], [191.3, 79.5], [193.2, 80.9], [194.8, 82.6], [196.2, 84.6], [197.4, 86.9], [198.1, 89.5], [198.4, 92], [198.4, 94.5],
      [198.1, 97], [197.5, 99.3], [196.7, 101.7], [195.5, 104], [194.3, 106.1], [192.8, 108], [191.2, 109.8], [189.5, 111.5], [187.6, 113],
      [185.6, 114.4], [183.5, 115.6], [181.3, 116.7], [179.1, 117.5], [176.8, 118.2],
    ],
  },
  {
    fill: "#00796A",
    points: [
      [28, 120], [24, 120], [21.3, 119.9], [18.9, 119.6], [16.3, 119], [13.9, 118.1], [11.6, 117], [9.4, 115.6], [7.4, 114.1],
      [5.6, 112.4], [3.9, 110.5], [2.5, 108.3], [1.4, 106], [0.7, 103.6], [0.2, 101.1], [0.1, 98.5], [0.5, 95.8], [1.1, 93.3],
      [2.3, 90.8], [3.8, 88.6], [5.6, 86.8], [7.7, 85.1], [9.9, 83.9], [12.3, 83], [14.7, 82.3], [17.3, 81.9], [19.9, 81.8],
      [22.6, 81.9], [25.1, 82.3], [27.6, 83], [30, 83.8], [36, 86], [48, 93], [60, 99], [72, 104], [84, 106],
      [96, 105], [108, 101], [120, 95], [132, 93], [146, 92], [158, 88], [165.2, 81.2], [167.4, 79.8], [169.7, 78.5],
      [172, 77.4], [174.6, 76.4], [177.1, 75.9], [179.7, 75.5], [182.4, 75.5], [185, 75.7], [187.6, 76.3], [189.9, 77.3], [192.3, 78.7],
      [194.3, 80.3], [196.1, 82.3], [197.6, 84.6], [198.6, 87], [199.3, 89.4], [199.6, 91.9], [199.6, 94.5], [199.3, 97.1], [198.7, 99.5],
      [197.7, 102.1], [196.6, 104.5], [195.2, 106.8], [193.6, 109], [191.8, 110.8], [190, 112.6], [187.9, 114.2], [185.8, 115.7], [183.5, 116.9],
      [181.2, 118], [178.9, 118.8], [176.4, 119.4], [173.6, 119.8], [170.4, 120],
    ],
  },
];

/**
 * The drawing's box: the grid with 2 units around it. Breathing lifts the highest peak (y 1) to
 * about y -1.2, and the outline must not touch the box anywhere: the side lobes reach x -0.2 and
 * 200.1, and the base lies on y 120. A browser snaps the box to whole device pixels (at 125% zoom,
 * say), which trims an edge lying on it, so the lobes would end in a hard cut instead of curving
 * into the base.
 */
export const VIEW_BOX = "-2 -2 204 124";
/** One breathing cycle, in seconds. */
export const BREATH_SECONDS = 5.7;

const n = (value) => String(Math.round(value * 10) / 10);

/** A closed ridge path: Catmull-Rom curves through the points, then a line back to the first. */
export function ridge(points) {
  const at = (i) => points[Math.max(0, Math.min(points.length - 1, i))];
  const [x0, y0] = points[0];
  let d = `M${n(x0)} ${n(y0)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, e] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    d +=
      `C${n(b[0] + (c[0] - a[0]) / 6)} ${n(b[1] + (c[1] - a[1]) / 6)} ` +
      `${n(c[0] - (e[0] - b[0]) / 6)} ${n(c[1] - (e[1] - b[1]) / 6)} ${n(c[0])} ${n(c[1])}`;
  }
  return `${d}Z`;
}

/**
 * Layer `index` at `turn` of the breathing cycle (0 to 1). `amplitude` scales the sway: 0 is the
 * still mark, 1 full breathing. Points lower than y 70 stay put, so the base never moves.
 */
export function breathed(points, index, turn, amplitude = 1) {
  return points.map(([x, y]) => {
    const lift = Math.max(0, 1 - y / 70) * amplitude;
    const phase = turn * 2 * Math.PI - x / 30 + index * 1.7;
    return [x + Math.sin(phase) * 3 * lift, y + Math.cos(phase) * 1.8 * lift];
  });
}

/** A layer at rest; a breathing one carries the id the mist's clips use. */
function restingLayer({ fill, points, breathes }, index, prefix) {
  const id = breathes === true ? ` id="${prefix}p${index + 1}"` : "";
  return `<g class="L L${index + 1}"><path${id} fill="${fill}" d="${ridge(points)}"/></g>`;
}

/**
 * The mark's drawing on its 200 x 120 grid, as SVG markup: definitions, then the layers, with a
 * mist band behind the second and the third layer. Every id starts with
 * `prefix`, so several marks can share a document. `layer(layer, index, prefix)` draws one layer
 * as a `<g class="L L<index + 1>">`; a breathing layer's path has the id `<prefix>p<index + 1>`,
 * which the mist's clips use. `transform` places the mark in a larger drawing.
 */
export function markMarkup({ prefix = "k", transform = "", layer = restingLayer } = {}) {
  // Each band sits behind the next layer and is clipped to the layers behind it, so it never
  // shows in the sky between peaks.
  const band = (cls, clip, cy, rx, ry) =>
    `<g clip-path="url(#${prefix}${clip})"><g mask="url(#${prefix}m)"><ellipse class="${cls}" cx="-80" cy="${cy}" rx="${rx}" ry="${ry}" filter="url(#${prefix}b)"/></g></g>`;
  const [l1, l2, ...front] = LAYERS.map((spec, index) => layer(spec, index, prefix));
  return (
    `<defs>` +
    `<clipPath id="${prefix}f1"><use href="#${prefix}p1"/></clipPath>` +
    `<clipPath id="${prefix}f2"><use href="#${prefix}p1"/><use href="#${prefix}p2"/></clipPath>` +
    `<filter id="${prefix}b" x="-50%" y="-200%" width="200%" height="500%"><feGaussianBlur stdDeviation="4"/></filter>` +
    `<linearGradient id="${prefix}g" gradientUnits="userSpaceOnUse" x1="0" x2="200" y1="0" y2="0">` +
    `<stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".3" stop-color="#fff"/>` +
    `<stop offset=".7" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>` +
    `<mask id="${prefix}m" maskUnits="userSpaceOnUse" x="0" y="-40" width="200" height="160">` +
    `<rect x="0" y="-40" width="200" height="160" fill="url(#${prefix}g)"/></mask>` +
    `</defs>\n` +
    `<g${transform === "" ? "" : ` transform="${transform}"`}>\n` +
    [l1, band("band", "f1", 46, 70, 6), l2, band("band band2", "f2", 70, 80, 7), ...front].join(
      "\n",
    ) +
    `\n</g>`
  );
}

/** The breathing rate while busy, a multiple of the resting rate (one cycle per `BREATH_SECONDS`). */
export const BUSY_RATE = 2;
/** How fast the rate follows a change: its exponential approach's time constant, in ms. */
export const RATE_EASE_MS = 700;
/** Breathing starts this long after birth, while rise-in still runs, and eases in over `BREATH_IN_MS`. */
const BREATH_DELAY_MS = 400;
const BREATH_IN_MS = 1400;

/**
 * A mark's motion state, which every drawing of it shares, so a later drawing continues the motion:
 * `born` (when it first appeared), `turn` (the breathing cycle's phase, 0 to 1) at time `at`, the
 * breathing `rate` there and the `target` rate it eases to. Times are `performance.now()` ms.
 */
export function createMarkClock(now, busy = false) {
  const rate = busy ? BUSY_RATE : 1;
  return { born: now, at: now, turn: 0, rate, target: rate };
}

/**
 * `clock` advanced to `now`. The rate approaches the target exponentially (`RATE_EASE_MS`) and the
 * phase is its exact integral, so a speed change never jumps the wave and the result does not
 * depend on how the interval is split into frames. A `now` before `clock.at` changes nothing.
 */
export function advanceBreath(clock, now) {
  const dt = now - clock.at;
  if (!(dt > 0)) return clock;
  const decay = Math.exp(-dt / RATE_EASE_MS);
  const gap = clock.rate - clock.target;
  const ms = clock.target * dt + gap * RATE_EASE_MS * (1 - decay);
  const turn = (clock.turn + ms / (BREATH_SECONDS * 1000)) % 1;
  return { ...clock, at: now, turn, rate: clock.target + gap * decay };
}

/** `clock` advanced to `now`, then easing towards the busy or the resting rate from there. */
export function retargetBreath(clock, now, busy) {
  return { ...advanceBreath(clock, now), target: busy ? BUSY_RATE : 1 };
}

/** The breathing sway's amplitude `age` ms after birth: 0, then eased in to 1. */
export function breathAmplitude(age) {
  const a = Math.min(1, Math.max(0, (age - BREATH_DELAY_MS) / BREATH_IN_MS));
  return a * a * (3 - 2 * a);
}

/**
 * Rise-in: the layers grow up from the base and fade in, far first, as the SVG files' `rise`
 * keyframes. Each layer scales about its bottom edge, the base, so every point stays between its
 * resting height and the base, inside the box; sliding a layer up from below would cut it there.
 */
const RISE_EASING = "cubic-bezier(.2,.8,.2,1)";
const RISE_KEYFRAMES = [
  { transform: "scaleY(0.6)", opacity: 0, easing: RISE_EASING },
  { offset: 0.6, opacity: 1, easing: RISE_EASING },
  { transform: "scaleY(1)" },
];
/** The mist bands' drift, as the SVG files': [duration, delay] in ms. */
const DRIFTS = [
  [6000, 1100],
  [8000, 2600],
];
let marks = 0;

/**
 * Draws the mark into `svg` (once per element) and moves it on `clock`: rise-in, breathing and the
 * mist. Rise-in and the mist run on the document timeline from `clock.born`, and breathing reads
 * the clock, so a mark drawn later for the same clock shows the same moment and the motion
 * continues. `busy` picks the faster breathing; `setBusy` eases to the other rate. Under
 * `prefers-reduced-motion: reduce` the mark is still. `stop` ends the motion, the mark at rest.
 */
export function animateMark(svg, clock, { busy = false } = {}) {
  if (svg.dataset.mark === undefined) {
    svg.dataset.mark = `karst-mark-${++marks}-`;
    svg.setAttribute("viewBox", VIEW_BOX);
    svg.innerHTML = markMarkup({ prefix: svg.dataset.mark });
    for (const band of svg.querySelectorAll(".band")) {
      band.setAttribute("fill", "#fff");
      band.setAttribute("opacity", "0.6");
    }
  }
  const prefix = svg.dataset.mark;
  const setBusy = (next) => {
    Object.assign(clock, retargetBreath(clock, performance.now(), next));
  };
  setBusy(busy);
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return { setBusy, stop() {} };
  const animations = [];
  const run = (element, keyframes, options) => {
    const animation = element.animate(keyframes, { fill: "both", ...options });
    animation.startTime = clock.born;
    animations.push(animation);
  };
  svg.querySelectorAll(".L").forEach((layer, index) => {
    layer.style.transformBox = "fill-box";
    layer.style.transformOrigin = "50% 100%";
    run(layer, RISE_KEYFRAMES, { duration: 850, delay: index * 90 });
  });
  svg.querySelectorAll(".band").forEach((band, index) =>
    run(band, [{ transform: "translateX(0)" }, { transform: "translateX(360px)" }], {
      duration: DRIFTS[index][0],
      delay: DRIFTS[index][1],
      iterations: Infinity,
      fill: "none",
    }),
  );
  const paths = LAYERS.map((layer, index) =>
    layer.breathes === true ? svg.getElementById(`${prefix}p${index + 1}`) : null,
  );
  const draw = (amplitude) =>
    LAYERS.forEach((layer, index) =>
      paths[index]?.setAttribute("d", ridge(breathed(layer.points, index, clock.turn, amplitude))),
    );
  // The current moment at once: a drawing that replaces another shows no frame at rest.
  draw(breathAmplitude(clock.at - clock.born));
  let frame = 0;
  const tick = (now) => {
    Object.assign(clock, advanceBreath(clock, now));
    draw(breathAmplitude(now - clock.born));
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
  return {
    setBusy,
    stop() {
      cancelAnimationFrame(frame);
      for (const animation of animations) animation.cancel();
      draw(0);
    },
  };
}
