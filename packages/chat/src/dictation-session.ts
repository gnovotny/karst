// One composer's dictation: drives a SpeechRecognition with the machine in `dictation.ts`, meters
// the microphone for the waveform (`voice-levels.ts`), runs the time limit, and offers the
// on-device language pack. Plain TS over injected browser APIs, so a test or a story drives it
// with a fake recognizer; `dictation-controls.tsx` shows its snapshots.
//
// SpeechRecognition reports no audio levels, so the waveform reads its own
// `getUserMedia({ audio: true })` stream through an `AnalyserNode`, opened once the recognizer
// started (its permission prompt is answered by then). Every end of a dictation (finish, cancel,
// error, dispose) stops the stream's tracks and closes the AudioContext, so the browser's
// microphone indicator goes off. A stream that cannot be opened leaves the bars flat. A result
// that finalises words marks the newest dot (`finalisedWords`, `LevelMeter.markWord`).
//
// One dictation runs per page: Chromium aborts a running recognition when another starts, so
// starting one cancels any other first.

import {
  dictating,
  dictationEngine,
  dictationFailureText,
  dictationStep,
  DICTATION_LIMIT_SECONDS,
  finalisedWords,
  FINISH_TIMEOUT_MS,
  IDLE_DICTATION,
  LIMIT_NOTICE,
  type DictationEngine,
  type DictationEvent,
  type DictationState,
  type SpeechAvailability,
  type SpeechRecognitionClass,
  type SpeechRecognitionLike,
} from "./dictation";
import {
  createLevelMeter,
  QUIET_WAVEFORM,
  WAVEFORM_STEP_MS,
  type VoiceLevel,
  type LevelMeter,
} from "./voice-levels";

/** `available()` that has not answered by then counts as absent: the default engine is used. */
export const AVAILABILITY_TIMEOUT_MS = 1_000;
/** While the pack is `downloading`, `available()` is asked again this often, at most this often. */
export const PACK_POLL_MS = 5_000;
export const PACK_POLL_LIMIT = 60;

/** The microphone stream and analyser the waveform reads; absent leaves the bars flat. */
export interface VoiceMeterSource {
  /** Opens the stream; resolves to a reader of one window of samples and a release. */
  open(): Promise<{ read(into: Float32Array<ArrayBuffer>): void; size: number; close(): void }>;
}

export interface DictationSessionHost {
  readonly recognition: SpeechRecognitionClass;
  /** BCP 47 language; the page's `navigator.language`. */
  readonly lang: string;
  readonly meter?: VoiceMeterSource;
  readonly now?: () => number;
  /** Whether to recognise on the device when the pack is there; on by default. */
  readonly onDevice?: () => boolean;
  /** Every change. */
  update(snapshot: DictationSnapshot): void;
  /** Dictated text for the end of the draft; also after dispose, for a dictation that was finishing. */
  commit(text: string): void;
}

/** A message by the composer: a failure, or the limit notice. */
export interface DictationMessage {
  readonly tone: "error" | "notice";
  readonly text: string;
}

export interface DictationSnapshot {
  readonly state: DictationState;
  readonly engine: DictationEngine;
  /** The language pack is being installed by this composer. */
  readonly installing: boolean;
  readonly levels: readonly VoiceLevel[];
  readonly elapsedSeconds: number;
  readonly message: DictationMessage | null;
}

export interface DictationSession {
  start(): void;
  finish(): void;
  cancel(): void;
  /** Installs the on-device pack; call from the click itself, `install()` needs user activation. */
  install(): void;
  /** Asks `available()` again and applies the on-device preference (it changed). */
  refresh(): void;
  /** Clears the message (another chat shows). */
  clearMessage(): void;
  snapshot(): DictationSnapshot;
  /**
   * Stops updating the host. A dictation under way is cancelled, except one finishing: the text
   * once Finish was pressed is kept, so it still commits when the recognizer answers.
   */
  dispose(): void;
}

/** The page's running dictation, cancelled when another starts. */
let pageDictation: DictationSession | undefined;

/** The engine `available()` reports for `lang`; null without it, when it fails or times out. */
async function availability(
  recognition: SpeechRecognitionClass,
  lang: string,
): Promise<SpeechAvailability | null> {
  if (typeof recognition.available !== "function") return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      recognition.available({ langs: [lang], processLocally: true }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), AVAILABILITY_TIMEOUT_MS);
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function createDictationSession(host: DictationSessionHost): DictationSession {
  const now = host.now ?? (() => Date.now());
  let state: DictationState = IDLE_DICTATION;
  let engine = dictationEngine(null);
  let installing = false;
  let levels: readonly VoiceLevel[] = QUIET_WAVEFORM;
  let elapsedSeconds = 0;
  let message: DictationMessage | null = null;
  let recognizer: SpeechRecognitionLike | undefined;
  // A start's generation: a dictation cancelled while its engine check ran starts nothing, and a
  // timer or meter of an earlier dictation touches nothing.
  let generation = 0;
  let disposed = false;
  let clock: ReturnType<typeof setInterval> | undefined;
  let finishTimer: ReturnType<typeof setTimeout> | undefined;
  let meterTimer: ReturnType<typeof setInterval> | undefined;
  let meterClose: (() => void) | undefined;
  // The running meter's levels; absent while no stream is read, so no dot takes a word mark.
  let meterLevels: LevelMeter | undefined;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let polls = 0;
  let startedAt = 0;
  let session!: DictationSession;

  const snapshot = (): DictationSnapshot => ({
    state,
    engine,
    installing,
    levels,
    elapsedSeconds,
    message,
  });
  const notify = (): void => {
    if (!disposed) host.update(snapshot());
  };

  const releaseMeter = (): void => {
    clearInterval(meterTimer);
    meterTimer = undefined;
    meterClose?.();
    meterClose = undefined;
    meterLevels = undefined;
  };
  const release = (): void => {
    clearInterval(clock);
    clock = undefined;
    clearTimeout(finishTimer);
    finishTimer = undefined;
    releaseMeter();
    levels = QUIET_WAVEFORM;
    if (pageDictation === session) pageDictation = undefined;
    const shown = recognizer;
    recognizer = undefined;
    if (shown !== undefined) {
      shown.onstart = null;
      shown.onresult = null;
      shown.onerror = null;
      shown.onend = null;
    }
  };

  const openMeter = (forGeneration: number): void => {
    if (host.meter === undefined) return;
    host.meter.open().then(
      (meter) => {
        // The dictation ended (or another began) while the stream opened: close it at once.
        if (disposed || forGeneration !== generation || state.phase !== "recording") {
          meter.close();
          return;
        }
        meterClose = meter.close;
        const samples = new Float32Array(meter.size);
        const reader = createLevelMeter();
        meterLevels = reader;
        meterTimer = setInterval(() => {
          meter.read(samples);
          levels = reader.sample(samples);
          notify();
        }, WAVEFORM_STEP_MS);
      },
      () => {
        // Decoration only: dictation goes on with flat bars.
      },
    );
  };

  const startClock = (): void => {
    startedAt = now();
    elapsedSeconds = 0;
    clearInterval(clock);
    clock = setInterval(() => {
      const elapsed = Math.min(DICTATION_LIMIT_SECONDS, Math.floor((now() - startedAt) / 1_000));
      if (elapsed !== elapsedSeconds) {
        elapsedSeconds = elapsed;
        notify();
      }
      if (elapsed >= DICTATION_LIMIT_SECONDS) dispatch({ type: "finish", limit: true });
    }, 250);
  };

  const dispatch = (event: DictationEvent): void => {
    const before = state;
    const step = dictationStep(state, event);
    state = step.state;
    const shown = recognizer;
    let committed = false;
    for (const effect of step.effects) {
      switch (effect.type) {
        case "restart":
          try {
            shown?.start();
          } catch {
            dispatch({ type: "fail", failure: "start-failed" });
            return;
          }
          break;
        case "stop": {
          // Armed first: the recognizer may end, and commit, inside `stop()`.
          const forGeneration = generation;
          clearTimeout(finishTimer);
          finishTimer = setTimeout(() => {
            if (forGeneration === generation) dispatch({ type: "finish-timeout" });
          }, FINISH_TIMEOUT_MS);
          shown?.stop();
          break;
        }
        case "abort":
          shown?.abort();
          break;
        case "commit":
          committed = true;
          host.commit(effect.text);
          break;
        case "release":
          release();
          break;
      }
    }
    if (event.type === "result" && meterLevels !== undefined && finalisedWords(before, state))
      levels = meterLevels.markWord();
    if (before.phase !== "recording" && state.phase === "recording") {
      startClock();
      openMeter(generation);
    }
    if (state.phase === "error" && state.failure !== null && before.phase !== "error")
      message = { tone: "error", text: dictationFailureText(state.failure, host.lang) };
    else if (state.phase === "idle" && state.atLimit && before.phase !== "idle" && committed)
      message = { tone: "notice", text: LIMIT_NOTICE };
    if (step.state !== before) notify();
  };

  const begin = (processLocally: boolean, forGeneration: number): void => {
    if (disposed || forGeneration !== generation || state.phase !== "starting") return;
    let made: SpeechRecognitionLike;
    try {
      made = new host.recognition();
      made.lang = host.lang;
      made.continuous = true;
      made.interimResults = true;
      if (processLocally) made.processLocally = true;
    } catch {
      dispatch({ type: "fail", failure: "start-failed" });
      return;
    }
    recognizer = made;
    made.onstart = () => dispatch({ type: "session-start", at: now() });
    made.onresult = (event) => {
      const results: { transcript: string; isFinal: boolean }[] = [];
      for (let index = 0; index < event.results.length; index += 1) {
        const result = event.results[index]!;
        results.push({ transcript: result[0]?.transcript ?? "", isFinal: result.isFinal });
      }
      dispatch({ type: "result", results });
    };
    made.onerror = (event) => dispatch({ type: "error", code: event.error });
    made.onend = () => dispatch({ type: "session-end", at: now() });
    try {
      made.start();
    } catch {
      dispatch({ type: "fail", failure: "start-failed" });
    }
  };

  // A pack on its way: ask again until it arrives or stops downloading, a bounded number of times.
  const poll = (): void => {
    clearTimeout(pollTimer);
    pollTimer = undefined;
    if (disposed || installing || engine.pack !== "downloading" || polls >= PACK_POLL_LIMIT) return;
    polls += 1;
    pollTimer = setTimeout(() => void check(), PACK_POLL_MS);
  };
  const check = async (): Promise<DictationEngine> => {
    engine = dictationEngine(
      await availability(host.recognition, host.lang),
      host.onDevice?.() ?? true,
    );
    notify();
    poll();
    return engine;
  };
  void check();

  session = {
    start() {
      if (disposed || dictating(state.phase)) return;
      // A finishing one keeps its text: Chromium aborts it, and its `end` commits what it heard.
      const other = pageDictation;
      if (other !== undefined && other !== session && other.snapshot().state.phase !== "finishing")
        other.cancel();
      pageDictation = session;
      message = null;
      generation += 1;
      clearTimeout(finishTimer);
      finishTimer = undefined;
      const forGeneration = generation;
      dispatch({ type: "start", at: now() });
      // Asked again each time: a pack may have arrived since the last answer.
      void check().then((current) => begin(current.processLocally, forGeneration));
    },
    finish() {
      dispatch({ type: "finish" });
    },
    cancel() {
      generation += 1;
      dispatch({ type: "cancel" });
    },
    install() {
      const install = host.recognition.install;
      if (disposed || installing || typeof install !== "function") return;
      installing = true;
      message = null;
      let pending: Promise<boolean>;
      try {
        // Called before any await: the click's user activation must still hold.
        pending = install.call(host.recognition, { langs: [host.lang], processLocally: true });
      } catch {
        pending = Promise.resolve(false);
      }
      notify();
      void pending
        .catch(() => false)
        .then(async (installed) => {
          installing = false;
          polls = 0;
          if (!installed)
            message = {
              tone: "error",
              text: `The language pack for ${host.lang} could not be downloaded. Dictation uses the browser's speech service.`,
            };
          await check();
        });
    },
    refresh() {
      if (!disposed) void check();
    },
    clearMessage() {
      if (message === null) return;
      message = null;
      notify();
    },
    snapshot,
    dispose() {
      if (disposed) return;
      clearTimeout(pollTimer);
      pollTimer = undefined;
      if (state.phase !== "finishing") {
        generation += 1;
        dispatch({ type: "cancel" });
        release();
      }
      disposed = true;
    },
  };
  return session;
}
