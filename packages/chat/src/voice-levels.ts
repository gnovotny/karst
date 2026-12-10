// The dictation waveform's levels. Every `WAVEFORM_STEP_MS` the driver hands over one window of
// the microphone's time-domain samples (from an `AnalyserNode`). The meter takes the window's
// mean power in dB and measures it from a noise floor: the quietest recent window, which speech
// only nudges upward. Sound `GATE_DB` above the floor starts a bar; `SPAN_DB` more fills it. The
// bar's height follows that share on a 1.5 power curve, eased up quickly and down slowly. Plain TS.
//
// When the recognizer finalises words, the newest dot is marked (`markWord`); the mark moves left
// with its dot as new levels arrive and leaves with it.
//
// Example: room noise at -58 dB sets the floor; speech at -40 dB is 18 - 4 = 14 dB past the gate,
// a share of 14 / 24 = 0.58 and a level of 0.58^1.5 = 0.45; from rest the bar shows 60 % of that.

/** How many dots the waveform shows (docs/specs/helm.md: a 24-bar waveform). */
export const WAVEFORM_DOTS = 24;
/** How often a new level arrives: about 13 a second, so the 24 dots hold the last 1.8 s. */
export const WAVEFORM_STEP_MS = 75;

/** A window this quiet carries no signal (no stream yet, or a muted track), dB. */
const NO_SIGNAL_DB = -85;
/**
 * The share of the gap the floor closes per window toward louder sound. Small, so ten seconds of
 * talk lift it by about a third of the gap, while a pause between phrases drops it back at once.
 */
const FLOOR_RISE_SHARE = 0.003;
/** How far above the floor sound must be to show, and the range above that which fills a bar, dB. */
const GATE_DB = 4;
const SPAN_DB = 24;
/** The share of the way to a new level the shown one moves per window, up and down. */
const ATTACK = 0.6;
const RELEASE = 0.3;

/** One dot: its level, and whether the recognizer finalised words as it was the newest. */
export interface VoiceLevel {
  readonly level: number;
  readonly word: boolean;
}

const QUIET_DOT: VoiceLevel = Object.freeze({ level: 0, word: false });

/** Flat bars: before the meter runs, or where the microphone stream could not be read. */
export const QUIET_WAVEFORM: readonly VoiceLevel[] = Object.freeze(
  new Array<VoiceLevel>(WAVEFORM_DOTS).fill(QUIET_DOT),
);

export interface LevelMeter {
  /** Takes one window of time-domain samples (-1..1) and returns the levels, oldest first. */
  sample(samples: ArrayLike<number>): readonly VoiceLevel[];
  /** Marks the newest dot as a word's and returns the levels. */
  markWord(): readonly VoiceLevel[];
}

/** The mean power of `samples` in dB (full scale 0 dB), at least -100 dB. */
function powerDb(samples: ArrayLike<number>): number {
  let sum = 0;
  for (let at = 0; at < samples.length; at += 1) {
    const value = samples[at]!;
    sum += value * value;
  }
  const mean = samples.length > 0 ? sum / samples.length : 0;
  return 10 * Math.log10(Math.max(mean, 1e-10));
}

export function createLevelMeter(): LevelMeter {
  let dots = QUIET_WAVEFORM;
  // No floor until the first window with a signal, normally room noise before the person speaks.
  let floor: number | undefined;
  let shown = 0;
  /** The bar height for a window at `db`: 0 at or under the gate, 1 at the top of the span. */
  const target = (db: number): number => {
    if (floor === undefined) return 0;
    const share = (db - floor - GATE_DB) / SPAN_DB;
    if (share <= 0) return 0;
    return share >= 1 ? 1 : share * Math.sqrt(share);
  };
  return {
    sample(samples) {
      const db = powerDb(samples);
      if (db > NO_SIGNAL_DB)
        floor = floor === undefined || db < floor ? db : floor + (db - floor) * FLOOR_RISE_SHARE;
      const next = target(db);
      shown += (next - shown) * (next > shown ? ATTACK : RELEASE);
      dots = [...dots.slice(1), { level: shown, word: false }];
      return dots;
    },
    markWord() {
      const newest = dots[dots.length - 1]!;
      if (!newest.word) dots = [...dots.slice(0, -1), { level: newest.level, word: true }];
      return dots;
    },
  };
}
