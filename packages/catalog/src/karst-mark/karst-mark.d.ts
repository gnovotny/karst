export interface MarkLayer {
  readonly fill: string;
  readonly breathes?: true;
  readonly points: readonly (readonly [number, number])[];
}
export const LAYERS: readonly MarkLayer[];
export const VIEW_BOX: string;
export const BREATH_SECONDS: number;
export const BUSY_RATE: number;
export const RATE_EASE_MS: number;

export function ridge(points: readonly (readonly [number, number])[]): string;
export function breathed(
  points: readonly (readonly [number, number])[],
  index: number,
  turn: number,
  amplitude?: number,
): [number, number][];
export function markMarkup(options?: {
  readonly prefix?: string;
  readonly transform?: string;
  readonly layer?: (layer: MarkLayer, index: number, prefix: string) => string;
}): string;

export interface MarkClock {
  readonly born: number;
  readonly at: number;
  readonly turn: number;
  readonly rate: number;
  readonly target: number;
}
export function createMarkClock(now: number, busy?: boolean): MarkClock;
export function advanceBreath(clock: MarkClock, now: number): MarkClock;
export function retargetBreath(clock: MarkClock, now: number, busy: boolean): MarkClock;
export function breathAmplitude(age: number): number;

export interface MarkMotion {
  setBusy(busy: boolean): void;
  stop(): void;
}
export function animateMark(
  svg: SVGSVGElement,
  clock: MarkClock,
  options?: { readonly busy?: boolean },
): MarkMotion;
