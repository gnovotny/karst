// Composer dictation through the browser's SpeechRecognition (Web Speech API): the engine choice,
// the state machine fed by recognition events, and the error texts. Plain TS, no DOM:
// `dictation-session.ts` drives a recognition with it and `dictation-controls.tsx` shows it.
//
// The flow: the text lands at the end of the draft with a separating space (`appendDictation`),
// Cancel discards it, and a recording stops at a 2-minute limit with a countdown and a warning.
// Karst uses the browser's recognizer, which hears words as they come and
// ends its session after silence or a network hiccup, so this machine restarts it and keeps the
// text already finalised. The first press in a browser opens an explainer instead of starting
// (`dictationPressAction`, its seen flag in `localStorage`).
//
// Example: "add a" (final) then "button" (interim) shows "add a button" with "button" dimmed; the
// session ends after silence and restarts; "to the header" arrives in the next session; Finish
// appends "add a button to the header" to the draft "Please" as "Please add a button to the header".

// ---------------------------------------------------------------------------------------------
// The Web Speech API, typed here: the DOM lib lacks `available()`, `install()` and
// `processLocally` (Web Speech API spec, `SpeechRecognitionOptions`).
// ---------------------------------------------------------------------------------------------

export type SpeechAvailability = "unavailable" | "downloadable" | "downloading" | "available";

export interface SpeechRecognitionOptionsLike {
  readonly langs: readonly string[];
  readonly processLocally?: boolean;
}

export interface SpeechResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  readonly [index: number]: { readonly transcript: string };
}

export interface SpeechResultEventLike {
  readonly resultIndex: number;
  readonly results: { readonly length: number; readonly [index: number]: SpeechResultLike };
}

export interface SpeechErrorEventLike {
  readonly error: string;
  readonly message?: string;
}

export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  processLocally?: boolean;
  onstart: ((event: Event) => void) | null;
  onresult: ((event: SpeechResultEventLike) => void) | null;
  onerror: ((event: SpeechErrorEventLike) => void) | null;
  onend: ((event: Event) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export interface SpeechRecognitionClass {
  new (): SpeechRecognitionLike;
  available?(options: SpeechRecognitionOptionsLike): Promise<SpeechAvailability>;
  install?(options: SpeechRecognitionOptionsLike): Promise<boolean>;
}

/**
 * The page's recognizer: `SpeechRecognition`, else Chromium's and WebKit's prefixed one; null in
 * Firefox, which has neither, and outside a secure context, where the API is not offered.
 */
export function speechRecognitionOf(view: {
  readonly isSecureContext?: boolean;
  readonly SpeechRecognition?: unknown;
  readonly webkitSpeechRecognition?: unknown;
}): SpeechRecognitionClass | null {
  if (view.isSecureContext !== true) return null;
  const found = view.SpeechRecognition ?? view.webkitSpeechRecognition;
  return typeof found === "function" ? (found as SpeechRecognitionClass) : null;
}

// ---------------------------------------------------------------------------------------------
// The engine
// ---------------------------------------------------------------------------------------------

/** Where a dictation's audio is recognised, and what the mic offers about the language pack. */
export interface DictationEngine {
  /** Set as the session's `processLocally`. */
  readonly processLocally: boolean;
  /** `device`: on this device. `service`: the browser's speech service, maybe remote. */
  readonly where: "device" | "service";
  /** `offer`: the pack can be downloaded. `downloading`: it is on its way. */
  readonly pack: "offer" | "downloading" | null;
  /** `available({ processLocally: true })`'s answer, whatever the preference; null without one. */
  readonly local: SpeechAvailability | null;
}

/**
 * The engine for `available({ langs: [lang], processLocally: true })`'s answer; null where the
 * browser has no `available()` (Safari, ChromeOS) or it failed. On-device when the pack is there;
 * otherwise the browser's default recognition, with the pack offered while it is downloadable. The
 * spec masks an installed pack as `downloadable` until this origin calls `install()`, so the offer
 * also stands for "allow on-device here". With `onDevice` off (the person's preference) it is the
 * browser's default recognition and offers nothing.
 */
export function dictationEngine(
  status: SpeechAvailability | null,
  onDevice = true,
): DictationEngine {
  const local = status;
  if (!onDevice) return { processLocally: false, where: "service", pack: null, local };
  if (status === "available") return { processLocally: true, where: "device", pack: null, local };
  if (status === "downloadable")
    return { processLocally: false, where: "service", pack: "offer", local };
  if (status === "downloading")
    return { processLocally: false, where: "service", pack: "downloading", local };
  return { processLocally: false, where: "service", pack: null, local };
}

/** The mic's tooltip: plain "Dictate", or that recognition runs on this device. */
export function engineText(engine: DictationEngine): string {
  return engine.where === "device" ? "Dictate · recognised on this device" : "Dictate";
}

/**
 * The Additional settings switch "Dictate on this device": whether it shows on, whether it can be
 * changed, and its one-line description. On while the preference holds and the pack is there or
 * on its way; it cannot be turned on where the browser recognises nothing locally.
 */
export function onDeviceSwitch(
  engine: DictationEngine,
  onDevice: boolean,
  installing: boolean,
): { readonly checked: boolean; readonly usable: boolean; readonly description: string } {
  const downloading = installing || (onDevice && engine.local === "downloading");
  const usable = engine.local !== null && engine.local !== "unavailable";
  const checked = onDevice && (downloading || engine.local === "available");
  const description = downloading
    ? "Downloading the language pack…"
    : !usable
      ? "Not available in this browser."
      : checked
        ? "Audio stays on this device."
        : engine.local === "available"
          ? "Audio goes to the browser's speech service."
          : "Downloads a language pack first.";
  return { checked, usable, description };
}

/**
 * Where the audio goes, as the first-press explainer says it above the language pack's download;
 * with `offered`, it also says what the download does.
 */
export function engineAudioText(engine: DictationEngine, offered: boolean): string {
  if (engine.where === "device") return "Audio stays on this device.";
  return offered
    ? "Audio is sent to the browser's speech service. Download the language pack to dictate on this device."
    : "Audio is sent to the browser's speech service.";
}

/**
 * What the language pack offers: `offer` a download, `downloading` while this composer installs it
 * or the browser fetches it, null when there is nothing to do (installed, or not offered).
 */
export function dictationPackAction(
  engine: DictationEngine,
  installing: boolean,
): "offer" | "downloading" | null {
  if (installing || engine.pack === "downloading") return "downloading";
  return engine.pack;
}

// ---------------------------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------------------------

/** A dictation stops itself after this many seconds. */
export const DICTATION_LIMIT_SECONDS = 120;
/** The pill counts down the time left in this many last seconds. */
export const DICTATION_COUNTDOWN_SECONDS = 15;
/** This many seconds before the limit the countdown turns to the warning colour and says so. */
export const DICTATION_WARNING_SECONDS = 10;
/**
 * A session that heard nothing and ended with an error (other than `no-speech`), or without one
 * sooner than this after it started, failed. `no-speech` alone is the person being silent: it
 * neither counts nor resets the count, so a silent dictation runs on until the limit.
 */
export const QUICK_FAILURE_MS = 1_500;
/** This many failed sessions in a row stop the dictation with an error instead of restarting. */
export const FAILURE_LIMIT = 3;
/** Finish waits this long for the recognizer's last words before it keeps what it has. */
export const FINISH_TIMEOUT_MS = 3_000;

/** `m:ss`. */
export function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------------------------
// The state machine
// ---------------------------------------------------------------------------------------------

/**
 * `starting`: the recognizer was asked to start (the permission prompt may be open). `recording`:
 * a session runs or is restarting. `finishing`: Finish or the limit stopped it; the last words may
 * still come. `cancelled` and `error` end a dictation, as `idle` before one.
 */
export type DictationPhase =
  | "idle"
  | "starting"
  | "recording"
  | "finishing"
  | "cancelled"
  | "error";

/** Why a dictation stopped with an error: a recognition error code, or one of the machine's. */
export type DictationFailure =
  | "not-allowed"
  | "service-not-allowed"
  | "audio-capture"
  | "network"
  | "language-not-supported"
  | "repeated"
  | "start-failed"
  | (string & {});

export interface DictationState {
  readonly phase: DictationPhase;
  /** The final text of the sessions that ended. */
  readonly kept: string;
  /** This session's final and interim text. */
  readonly final: string;
  readonly interim: string;
  /** When this session started, and whether it heard anything. */
  readonly sessionAt: number;
  readonly heard: boolean;
  /** Failed sessions in a row (`FAILURE_LIMIT`). */
  readonly failures: number;
  /** The error this session reported, if any. */
  readonly sessionError: string | null;
  /** The last failed session's error, named when the failures run out. */
  readonly lastError: string | null;
  readonly failure: DictationFailure | null;
  /** Finish came from the time limit. */
  readonly atLimit: boolean;
}

export const IDLE_DICTATION: DictationState = Object.freeze({
  phase: "idle",
  kept: "",
  final: "",
  interim: "",
  sessionAt: 0,
  heard: false,
  failures: 0,
  sessionError: null,
  lastError: null,
  failure: null,
  atLimit: false,
});

/** One recognition result as the machine reads it. */
export interface DictationResult {
  readonly transcript: string;
  readonly isFinal: boolean;
}

export type DictationEvent =
  /** The person pressed the mic. */
  | { readonly type: "start"; readonly at: number }
  /** The recognizer's `start`. */
  | { readonly type: "session-start"; readonly at: number }
  /** The session's results so far (`event.results`, cumulative per session). */
  | { readonly type: "result"; readonly results: readonly DictationResult[] }
  | { readonly type: "error"; readonly code: string }
  | { readonly type: "session-end"; readonly at: number }
  | { readonly type: "finish"; readonly limit?: boolean }
  | { readonly type: "finish-timeout" }
  | { readonly type: "cancel" }
  /** The recognizer could not be made or started. */
  | { readonly type: "fail"; readonly failure: DictationFailure };

/**
 * What the driver does: start the recognizer again, stop it (keeping its last words) or abort it,
 * put text at the end of the draft, and release the microphone and the timers.
 */
export type DictationEffect =
  | { readonly type: "restart" }
  | { readonly type: "stop" }
  | { readonly type: "abort" }
  | { readonly type: "commit"; readonly text: string }
  | { readonly type: "release" };

export interface DictationStep {
  readonly state: DictationState;
  readonly effects: readonly DictationEffect[];
}

/**
 * Errors after which the next session can succeed; the session's `end` restarts it. `aborted` is
 * not one: the session aborts only after it left the dictation, so an `aborted` it sees came from
 * elsewhere (another recognition on the page) and ends the dictation, keeping its text.
 */
const RESTARTABLE = new Set(["no-speech", "network"]);

/** Whether a dictation is under way (the mic shows the pill or its spinner). */
export function dictating(phase: DictationPhase): boolean {
  return phase === "starting" || phase === "recording" || phase === "finishing";
}

/**
 * Scripts written without spaces between words (Chinese, Japanese, Thai, Lao, Khmer, Myanmar), and
 * CJK and full-width punctuation.
 */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\u3000-\u303f\uff00-\uffef]/u;

/**
 * `a` then `b`: a space between them only when neither side has whitespace at the join and the
 * characters meeting there are not both of a script written without spaces.
 */
export function joinText(a: string, b: string): string {
  if (a === "" || b === "") return a + b;
  if (/\s$/u.test(a) || /^\s/u.test(b)) return a + b;
  const last = Array.from(a).at(-1)!;
  const first = Array.from(b)[0]!;
  if (UNSPACED.test(last) && UNSPACED.test(first)) return a + b;
  return `${a} ${b}`;
}

/** `a` then `b` trimmed, joined by `joinText`. */
export function joinSpaced(a: string, b: string): string {
  const text = b.trim();
  return text === "" ? a : joinText(a, text);
}

/** The draft with dictated `text` at its end, joined by `joinSpaced`. */
export function appendDictation(draft: string, text: string): string {
  return joinSpaced(draft, text);
}

/** Everything heard: the kept sessions, then this session's final and interim text. */
export function heardText(state: DictationState): string {
  return joinSpaced(joinSpaced(state.kept, state.final), state.interim).trim();
}

const committed = (text: string): DictationEffect[] =>
  text.trim() === "" ? [] : [{ type: "commit", text: text.trim() }];

/** One step of the machine. Events that do not apply to the phase change nothing. */
export function dictationStep(state: DictationState, event: DictationEvent): DictationStep {
  const same: DictationStep = { state, effects: [] };
  switch (event.type) {
    case "start":
      if (dictating(state.phase)) return same;
      return { state: { ...IDLE_DICTATION, phase: "starting", sessionAt: event.at }, effects: [] };
    case "session-start":
      if (state.phase !== "starting" && state.phase !== "recording") return same;
      return { state: { ...state, phase: "recording", sessionAt: event.at }, effects: [] };
    case "result": {
      if (!dictating(state.phase)) return same;
      let final = "";
      let interim = "";
      for (const result of event.results) {
        if (result.isFinal) final = joinText(final, result.transcript);
        else interim = joinText(interim, result.transcript);
      }
      const heard = state.heard || (final + interim).trim() !== "";
      return {
        state: {
          ...state,
          final: final.trim(),
          interim: interim.trim(),
          heard,
          failures: heard ? 0 : state.failures,
        },
        effects: [],
      };
    }
    case "error": {
      if (!dictating(state.phase)) return same;
      if (RESTARTABLE.has(event.code))
        return { state: { ...state, sessionError: event.code }, effects: [] };
      if (event.code === "aborted") {
        if (state.phase === "finishing") return same;
        return {
          state: { ...IDLE_DICTATION },
          effects: [...committed(heardText(state)), { type: "release" }],
        };
      }
      // Anything else will fail again: stop, and keep the words the recognizer fixed.
      return {
        state: { ...state, phase: "error", failure: event.code },
        effects: [
          { type: "abort" },
          ...committed(joinSpaced(state.kept, state.final)),
          { type: "release" },
        ],
      };
    }
    case "session-end": {
      if (state.phase === "finishing") {
        return {
          state: { ...IDLE_DICTATION, atLimit: state.atLimit },
          effects: [...committed(heardText(state)), { type: "release" }],
        };
      }
      if (state.phase !== "starting" && state.phase !== "recording") return same;
      // Words the session showed but did not finalise stay: the next session starts empty.
      const kept = heardText(state);
      const error = state.sessionError;
      const failed =
        !state.heard &&
        (error === null ? event.at - state.sessionAt < QUICK_FAILURE_MS : error !== "no-speech");
      const silent = !state.heard && error === "no-speech";
      const failures = failed ? state.failures + 1 : silent ? state.failures : 0;
      const lastError = failed ? (error ?? "repeated") : state.lastError;
      if (failures >= FAILURE_LIMIT) {
        return {
          state: {
            ...state,
            phase: "error",
            kept,
            final: "",
            interim: "",
            failures,
            lastError,
            failure: lastError ?? "repeated",
          },
          effects: [...committed(kept), { type: "release" }],
        };
      }
      return {
        state: {
          ...state,
          phase: "recording",
          kept,
          final: "",
          interim: "",
          heard: false,
          sessionAt: event.at,
          failures,
          sessionError: null,
          lastError,
        },
        effects: [{ type: "restart" }],
      };
    }
    case "finish":
      if (state.phase === "starting") return dictationStep(state, { type: "cancel" });
      if (state.phase !== "recording") return same;
      return {
        state: { ...state, phase: "finishing", atLimit: event.limit === true },
        effects: [{ type: "stop" }],
      };
    case "finish-timeout":
      if (state.phase !== "finishing") return same;
      return {
        state: { ...IDLE_DICTATION, atLimit: state.atLimit },
        effects: [{ type: "abort" }, ...committed(heardText(state)), { type: "release" }],
      };
    case "cancel":
      if (!dictating(state.phase)) return same;
      return {
        state: { ...IDLE_DICTATION, phase: "cancelled" },
        effects: [{ type: "abort" }, { type: "release" }],
      };
    case "fail":
      if (!dictating(state.phase)) return same;
      return {
        state: { ...state, phase: "error", failure: event.failure },
        effects: [{ type: "abort" }, ...committed(heardText(state)), { type: "release" }],
      };
  }
}

/** The message for a failure, short, for the composer's error slot. */
export function dictationFailureText(failure: DictationFailure, lang: string): string {
  switch (failure) {
    case "not-allowed":
      return "Microphone access is blocked for this page. Allow it in the browser, then try again.";
    case "service-not-allowed":
      return "The browser does not allow speech recognition on this page.";
    case "audio-capture":
      return "No microphone was found.";
    case "network":
      return "Dictation could not reach the browser's speech service. Some browsers, such as Brave, do not provide one.";
    case "language-not-supported":
      return `Dictation does not support ${lang}.`;
    case "repeated":
      return "Dictation stopped: speech recognition kept ending as soon as it started.";
    case "start-failed":
      return "Dictation could not start.";
    default:
      return `Dictation failed (${failure}).`;
  }
}

// ---------------------------------------------------------------------------------------------
// The first-press explainer
// ---------------------------------------------------------------------------------------------

/**
 * Whether this browser has seen the explainer: one `localStorage` key. Storage that is absent or
 * throws (a blocked or opaque origin) keeps the answer for the page instead.
 */
export const DICTATION_INTRO_STORAGE_KEY = "karst.chat.dictation-intro.v1";

export interface DictationIntro {
  seen(): boolean;
  markSeen(): void;
}

/** The seen flag over `storage`, read on each call; `storage` may itself throw. */
export function createDictationIntro(
  storage: () => Pick<Storage, "getItem" | "setItem"> | null | undefined,
): DictationIntro {
  let seenHere = false;
  return {
    seen() {
      if (seenHere) return true;
      try {
        return storage()?.getItem(DICTATION_INTRO_STORAGE_KEY) === "1";
      } catch {
        return false;
      }
    },
    markSeen() {
      seenHere = true;
      try {
        storage()?.setItem(DICTATION_INTRO_STORAGE_KEY, "1");
      } catch {
        // Kept in `seenHere` for this page.
      }
    },
  };
}

/** The page's seen flag, shared by every composer on it. */
export const pageDictationIntro: DictationIntro = createDictationIntro(
  () => globalThis.localStorage,
);

/**
 * Whether this browser dictates on the device when it can: one `localStorage` key, on unless it
 * holds `0`. Storage that is absent or throws keeps the choice for the page instead.
 */
export const DICTATION_ON_DEVICE_STORAGE_KEY = "karst.chat.dictation-on-device.v1";

export interface DictationOnDevice {
  on(): boolean;
  set(on: boolean): void;
}

/** The preference over `storage`, read on each call; `storage` may itself throw. */
export function createDictationOnDevice(
  storage: () => Pick<Storage, "getItem" | "setItem"> | null | undefined,
): DictationOnDevice {
  let here: boolean | undefined;
  return {
    on() {
      if (here !== undefined) return here;
      try {
        return storage()?.getItem(DICTATION_ON_DEVICE_STORAGE_KEY) !== "0";
      } catch {
        return true;
      }
    },
    set(on) {
      here = on;
      try {
        storage()?.setItem(DICTATION_ON_DEVICE_STORAGE_KEY, on ? "1" : "0");
      } catch {
        // Kept in `here` for this page.
      }
    },
  };
}

/** The page's preference, shared by every composer on it. */
export const pageDictationOnDevice: DictationOnDevice = createDictationOnDevice(
  () => globalThis.localStorage,
);

/**
 * What a press of the mic does in `phase`: cancel while the recognizer starts, else start, or open
 * the explainer while this browser has not seen it. Null while the pill shows (no mic to press).
 */
export function dictationPressAction(
  phase: DictationPhase,
  introSeen: boolean,
): "cancel" | "start" | "explain" | null {
  if (phase === "starting") return "cancel";
  if (dictating(phase)) return null;
  return introSeen ? "start" : "explain";
}

/** The explainer's line about the limit. */
export const DICTATION_LIMIT_TEXT = `A dictation stops after ${String(DICTATION_LIMIT_SECONDS / 60)} minutes.`;

/** Whether a result finalised words: the session's final text holds more words than before. */
export function finalisedWords(before: DictationState, after: DictationState): boolean {
  const count = (text: string): number => text.split(/\s+/u).filter(Boolean).length;
  return count(after.final) > count(before.final);
}

/** What a key does to a dictation in `phase`; null leaves it to the composer. */
export type DictationKeyAction = "cancel" | "finish" | null;

/**
 * Escape cancels a dictation under way and Enter (no Shift, outside a composition) finishes it;
 * neither sends. The host's own keys (Helm's `@` list) run first, so a key it takes never reaches
 * this.
 */
export function dictationKeyAction(
  event: { readonly key: string; readonly shiftKey: boolean; readonly isComposing: boolean },
  phase: DictationPhase,
): DictationKeyAction {
  if (!dictating(phase) || event.isComposing) return null;
  if (event.key === "Escape") return "cancel";
  if (event.key === "Enter" && !event.shiftKey) return "finish";
  return null;
}

/**
 * What the composer does when its chat changed (`moved`) or it stopped taking input (`blocked`):
 * a dictation under way is cancelled, except once Finish was pressed (that text is kept and lands
 * in the chat the dictation started in); with none under way, the next one belongs to the chat now
 * shown (`rebind`).
 */
export function dictationContextAction(
  phase: DictationPhase,
  moved: boolean,
  blocked: boolean,
): "cancel" | "rebind" | null {
  if (phase === "finishing") return null;
  if (dictating(phase)) return moved || blocked ? "cancel" : null;
  return moved ? "rebind" : null;
}

export const LIMIT_NOTICE =
  "Dictation stopped at the 2-minute limit. What you said is in the message.";

/** The words the overlay shows after the draft, and how many at the end are not final yet. */
export interface DictationWords {
  readonly words: readonly string[];
  readonly interim: number;
  /** Finishing: nothing is dimmed and the caret hides. */
  readonly final: boolean;
}

/** The overlay's words for `state`, or null when nothing was heard. */
export function dictationWords(state: DictationState): DictationWords | null {
  if (!dictating(state.phase)) return null;
  const words = heardText(state).split(/\s+/u).filter(Boolean);
  if (words.length === 0) return null;
  const final = state.phase === "finishing";
  const interim = final ? 0 : state.interim.split(/\s+/u).filter(Boolean).length;
  return { words, interim, final };
}
