// The tab hill's shape and motion (dock design R25): a steep hill standing on the tab bar's bottom
// edge behind the selected icon. When the selection moves the hill slides there in 230 ms on an
// ease-out curve, spreading, sinking a little and leaning toward the tab it goes to, most at
// mid-slide, then stands up again. Every frame has the same command list, so only numbers change.

/** A hill: its base centre, base width and height, and how far the summit leans from the centre. */
export interface Hill {
  readonly centre: number;
  readonly width: number;
  readonly height: number;
  readonly lean: number;
}

/** One slide's duration. */
export const TAB_HILL_MS = 230;
/** How much wider (fraction) and lower the hill is at mid-slide. */
const SPREAD = 0.45;
const SINK = 0.12;
/** How far the summit leans at mid-slide, as a fraction of the goal's width. */
const LEAN = 0.3;
/** A resting hill is this much wider than its tab, and this much lower than the bar. */
const REST_WIDTH = 1.15;
const REST_GAP = 3;

/** A CSS `cubic-bezier(x1, y1, x2, y2)` timing function: progress at time `t`, by bisection. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const at = (a: number, b: number, s: number): number =>
    3 * a * s * (1 - s) ** 2 + 3 * b * s ** 2 * (1 - s) + s ** 3;
  return (t) => {
    let low = 0;
    let high = 1;
    for (let step = 0; step < 24; step += 1) {
      const mid = (low + high) / 2;
      if (at(x1, x2, mid) < t) low = mid;
      else high = mid;
    }
    return at(y1, y2, (low + high) / 2);
  };
}

/** A gentle ease-out: about 9 frames of visible motion over a slide at 60 Hz, where the pill's
 * front-loaded curve showed about 5 in 160 ms. */
const SLIDE = cubicBezier(0, 0, 0.2, 1);

/** The hill at rest over a tab spanning `left` to `left + width`, on a bar `base` px high. */
export function restingHill(left: number, width: number, base: number): Hill {
  return { centre: left + width / 2, width: width * REST_WIDTH, height: base - REST_GAP, lean: 0 };
}

/** The hill `t` (0 to 1) of the way through a slide from `from` to `to`. */
export function slidingHill(from: Hill, to: Hill, t: number): Hill {
  const eased = SLIDE(Math.min(1, Math.max(0, t)));
  const motion = Math.sin(Math.PI * Math.min(1, eased));
  const lerp = (a: number, b: number): number => a + (b - a) * eased;
  return {
    centre: lerp(from.centre, to.centre),
    width: lerp(from.width, to.width) * (1 + SPREAD * motion),
    height: lerp(from.height, to.height) * (1 - SINK * motion),
    lean: Math.sign(to.centre - from.centre) * to.width * LEAN * motion,
  };
}

/** The hill's outline on the bar's bottom edge `base`: two curves meeting at a round summit. */
export function hillPath(hill: Hill, base: number): string {
  const { centre: c, width: w, height: h, lean } = hill;
  const top = base - h;
  const f = (value: number): string => value.toFixed(2);
  return [
    `M${f(c - w / 2)},${f(base)}`,
    `C${f(c - w / 2 + w * 0.26)},${f(base)} ${f(c - w * 0.3 + lean)},${f(top)} ${f(c + lean)},${f(top)}`,
    `C${f(c + w * 0.3 + lean)},${f(top)} ${f(c + w / 2 - w * 0.26)},${f(base)} ${f(c + w / 2)},${f(base)}`,
    "Z",
  ].join(" ");
}
