// Composer dictation below the DOM: the engine choice from `available()`, the state machine fed by
// recognition events (final and interim text, spacing, restarts, errors), the composer's key and
// chat-switch decisions, the first press's explainer and its seen flag, the language pack's action,
// the session driving a fake recognizer (restart bound, commit, cancel, the time limit, one
// dictation per page, the meter's release, word marks, the language pack), and the waveform's level
// maths and word marks.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  appendDictation,
  createDictationIntro,
  createDictationOnDevice,
  dictationContextAction,
  dictationEngine,
  dictationFailureText,
  dictationKeyAction,
  dictationPackAction,
  dictationPressAction,
  dictationStep,
  dictationWords,
  DICTATION_INTRO_STORAGE_KEY,
  DICTATION_ON_DEVICE_STORAGE_KEY,
  DICTATION_LIMIT_SECONDS,
  engineText,
  engineAudioText,
  FAILURE_LIMIT,
  finalisedWords,
  FINISH_TIMEOUT_MS,
  formatDuration,
  heardText,
  IDLE_DICTATION,
  joinText,
  LIMIT_NOTICE,
  onDeviceSwitch,
  speechRecognitionOf,
  type DictationEvent,
  type DictationState,
  type SpeechAvailability,
  type SpeechRecognitionLike,
  type SpeechResultEventLike,
} from "../src/dictation";
import {
  AVAILABILITY_TIMEOUT_MS,
  createDictationSession,
  PACK_POLL_MS,
  type DictationSession,
  type DictationSnapshot,
} from "../src/dictation-session";
import {
  createLevelMeter,
  QUIET_WAVEFORM,
  WAVEFORM_DOTS,
  WAVEFORM_STEP_MS,
} from "../src/voice-levels";

function run(events: readonly DictationEvent[], from: DictationState = IDLE_DICTATION) {
  let state = from;
  const effects: string[] = [];
  for (const event of events) {
    const step = dictationStep(state, event);
    state = step.state;
    for (const effect of step.effects)
      effects.push(effect.type === "commit" ? `commit:${effect.text}` : effect.type);
  }
  return { state, effects };
}

const final = (transcript: string) => ({ transcript, isFinal: true });
const interim = (transcript: string) => ({ transcript, isFinal: false });

describe("the recognizer and the engine", () => {
  test("the page's recognizer, the prefixed one, none in Firefox or outside a secure context", () => {
    class Recognition {}
    expect(speechRecognitionOf({ isSecureContext: true, SpeechRecognition: Recognition })).toBe(
      Recognition,
    );
    expect(
      speechRecognitionOf({ isSecureContext: true, webkitSpeechRecognition: Recognition }),
    ).toBe(Recognition);
    expect(speechRecognitionOf({ isSecureContext: true })).toBeNull();
    expect(
      speechRecognitionOf({ isSecureContext: false, SpeechRecognition: Recognition }),
    ).toBeNull();
  });

  test("on-device when the pack is there, else the browser's service with the pack's state", () => {
    expect(dictationEngine("available")).toEqual({
      processLocally: true,
      where: "device",
      pack: null,
      local: "available",
    });
    expect(dictationEngine("downloadable")).toEqual({
      processLocally: false,
      where: "service",
      pack: "offer",
      local: "downloadable",
    });
    expect(dictationEngine("downloading").pack).toBe("downloading");
    for (const status of ["unavailable", null] as const)
      expect(dictationEngine(status)).toEqual({
        processLocally: false,
        where: "service",
        pack: null,
        local: status,
      });
    // The preference off: the browser's service, nothing offered, the answer kept.
    for (const status of ["available", "downloadable", "downloading"] as const)
      expect(dictationEngine(status, false)).toEqual({
        processLocally: false,
        where: "service",
        pack: null,
        local: status,
      });
    expect(engineText(dictationEngine("available"))).toMatch(/on this device/u);
    expect(engineText(dictationEngine(null))).toBe("Dictate");
  });
});

describe("the dictation machine", () => {
  test("final and interim text accumulate; a session that ends keeps both and restarts", () => {
    const { state, effects } = run([
      { type: "start", at: 0 },
      { type: "session-start", at: 10 },
      { type: "result", results: [final("add a"), interim(" button")] },
    ]);
    expect(state.phase).toBe("recording");
    expect(dictationWords(state)).toEqual({
      words: ["add", "a", "button"],
      interim: 1,
      final: false,
    });
    const ended = run(
      [
        { type: "session-end", at: 6_000 },
        { type: "session-start", at: 6_010 },
        { type: "result", results: [final(" to the header")] },
      ],
      state,
    );
    expect([...effects, ...ended.effects]).toEqual(["restart"]);
    expect(heardText(ended.state)).toBe("add a button to the header");
    expect(dictationWords(ended.state)?.interim).toBe(0);
  });

  test("no-speech and network end a session that restarts; the text so far stays", () => {
    const { state, effects } = run([
      { type: "start", at: 0 },
      { type: "session-start", at: 0 },
      { type: "result", results: [final("hello")] },
      { type: "error", code: "no-speech" },
      { type: "session-end", at: 8_000 },
      { type: "error", code: "network" },
      { type: "session-end", at: 20_000 },
    ]);
    expect(effects).toEqual(["restart", "restart"]);
    expect(state.phase).toBe("recording");
    expect(state.kept).toBe("hello");
  });

  test("sessions that fail at once stop after the limit, naming the network when it said so", () => {
    const quick: DictationEvent[] = [];
    for (let at = 0; at < FAILURE_LIMIT; at += 1)
      quick.push({ type: "error", code: "network" }, { type: "session-end", at: at * 10 + 5 });
    const network = run([{ type: "start", at: 0 }, ...quick]);
    expect(network.state.phase).toBe("error");
    expect(network.state.failure).toBe("network");
    expect(network.effects).toEqual(["restart", "restart", "release"]);
    expect(dictationFailureText("network", "en-US")).toMatch(/speech service/u);

    const silent: DictationEvent[] = [{ type: "start", at: 0 }];
    for (let at = 0; at < FAILURE_LIMIT; at += 1)
      silent.push({ type: "session-end", at: at * 10 + 5 });
    expect(run(silent).state.failure).toBe("repeated");
  });

  test("sessions that fail slowly with an error stop too, naming the last error", () => {
    // Each session errors after 2 s having heard nothing: 40 of these used to restart until the limit.
    const slow: DictationEvent[] = [{ type: "start", at: 0 }];
    for (let index = 0; index < 40; index += 1)
      slow.push(
        { type: "session-start", at: index * 2_000 },
        { type: "error", code: "network" },
        { type: "session-end", at: index * 2_000 + 2_000 },
      );
    const { state, effects } = run(slow);
    expect(state.phase).toBe("error");
    expect(state.failure).toBe("network");
    expect(effects).toEqual(["restart", "restart", "release"]);
  });

  test("silence (no-speech) never stops a dictation and leaves the failure count as it was", () => {
    const events: DictationEvent[] = [
      { type: "start", at: 0 },
      { type: "session-start", at: 0 },
      { type: "error", code: "network" },
      { type: "session-end", at: 100 },
    ];
    for (let index = 1; index <= 30; index += 1)
      events.push(
        { type: "session-start", at: index * 8_000 },
        { type: "error", code: "no-speech" },
        // A browser may end a silent session at once; it is still silence, not a failure.
        { type: "session-end", at: index * 8_000 + 50 },
      );
    const { state, effects } = run(events);
    expect(state.phase).toBe("recording");
    expect(state.failures).toBe(1);
    expect(effects.every((effect) => effect === "restart")).toBe(true);
  });

  test("an aborted the dictation did not cause ends it, keeping its text; while finishing it is ignored", () => {
    const { state, effects } = run([
      { type: "start", at: 0 },
      { type: "session-start", at: 0 },
      { type: "result", results: [final("first part"), interim("second")] },
      { type: "error", code: "aborted" },
      { type: "session-end", at: 4_000 },
    ]);
    expect(effects).toEqual(["commit:first part second", "release"]);
    expect(state.phase).toBe("idle");

    const finishing = run([
      { type: "start", at: 0 },
      { type: "session-start", at: 0 },
      { type: "result", results: [final("keep me")] },
      { type: "finish" },
      { type: "error", code: "aborted" },
      { type: "session-end", at: 4_000 },
    ]);
    expect(finishing.effects).toEqual(["stop", "commit:keep me", "release"]);
  });

  test("Finish while starting cancels: nothing was heard yet", () => {
    const { state, effects } = run([{ type: "start", at: 0 }, { type: "finish" }]);
    expect(state.phase).toBe("cancelled");
    expect(effects).toEqual(["abort", "release"]);
  });

  test("a session that heard something resets the failure count", () => {
    const { state } = run([
      { type: "start", at: 0 },
      { type: "session-end", at: 5 },
      { type: "session-end", at: 10 },
      { type: "result", results: [final("still here")] },
      { type: "session-end", at: 15 },
      { type: "session-end", at: 20 },
    ]);
    expect(state.phase).toBe("recording");
    expect(state.failures).toBe(1);
  });

  test("a permission, microphone or language error stops at once and keeps the final words", () => {
    for (const code of [
      "not-allowed",
      "service-not-allowed",
      "audio-capture",
      "language-not-supported",
    ]) {
      const { state, effects } = run([
        { type: "start", at: 0 },
        { type: "session-start", at: 0 },
        { type: "result", results: [final("keep this"), interim(" maybe")] },
        { type: "error", code },
        { type: "session-end", at: 100 },
      ]);
      expect(state.phase).toBe("error");
      expect(state.failure).toBe(code);
      expect(effects).toEqual(["abort", "commit:keep this", "release"]);
      expect(dictationFailureText(code, "eo")).not.toBe("");
    }
    expect(dictationFailureText("language-not-supported", "eo")).toMatch(/eo/u);
  });

  test("Finish stops the recognizer and commits everything heard when the session ends", () => {
    const { state, effects } = run([
      { type: "start", at: 0 },
      { type: "session-start", at: 0 },
      { type: "result", results: [final("one"), interim(" two")] },
      { type: "finish" },
      { type: "result", results: [final("one"), final(" two three")] },
      { type: "session-end", at: 4_000 },
    ]);
    expect(effects).toEqual(["stop", "commit:one two three", "release"]);
    expect(state.phase).toBe("idle");
  });

  test("a Finish the recognizer never answers commits what it has after the timeout", () => {
    const { effects } = run([
      { type: "start", at: 0 },
      { type: "session-start", at: 0 },
      { type: "result", results: [interim("half heard")] },
      { type: "finish", limit: true },
      { type: "finish-timeout" },
    ]);
    expect(effects).toEqual(["stop", "abort", "commit:half heard", "release"]);
  });

  test("Cancel discards the dictation's text", () => {
    const { state, effects } = run([
      { type: "start", at: 0 },
      { type: "session-start", at: 0 },
      { type: "result", results: [final("never mind")] },
      { type: "cancel" },
      { type: "session-end", at: 50 },
    ]);
    expect(effects).toEqual(["abort", "release"]);
    expect(state.phase).toBe("cancelled");
    expect(dictationWords(state)).toBeNull();
  });

  test("results within a session are spaced only where neither side has whitespace", () => {
    const { state } = run([
      { type: "start", at: 0 },
      { type: "session-start", at: 0 },
      {
        type: "result",
        results: [final("add a"), final(" button"), final("to it"), interim("now"), interim(" ok")],
      },
    ]);
    expect(state.final).toBe("add a button to it");
    expect(state.interim).toBe("now ok");
    const cjk = run([
      { type: "start", at: 0 },
      { type: "session-start", at: 0 },
      { type: "result", results: [final("你好"), final("世界")] },
      { type: "session-end", at: 5_000 },
      { type: "session-start", at: 5_000 },
      { type: "result", results: [final("再见")] },
    ]);
    expect(heardText(cjk.state)).toBe("你好世界再见");
  });

  test("no space joins scripts written without spaces; other joins get one", () => {
    expect(joinText("你好", "世界")).toBe("你好世界");
    expect(joinText("こんにちは。", "元気")).toBe("こんにちは。元気");
    expect(joinText("สวัสดี", "ครับ")).toBe("สวัสดีครับ");
    expect(joinText("Hello", "世界")).toBe("Hello 世界");
    expect(joinText("世界", "ok")).toBe("世界 ok");
    expect(joinText("a ", "b")).toBe("a b");
    expect(joinText("a", " b")).toBe("a b");
    expect(appendDictation("草稿", "加一个按钮")).toBe("草稿加一个按钮");
  });

  test("dictated text lands at the end of the draft with a separating space", () => {
    expect(appendDictation("", "hello")).toBe("hello");
    expect(appendDictation("Please", "add a button ")).toBe("Please add a button");
    expect(appendDictation("Line\n", "next")).toBe("Line\nnext");
    expect(appendDictation("see ￼", "this")).toBe("see ￼ this");
    expect(appendDictation("kept", "  ")).toBe("kept");
    expect(formatDuration(107)).toBe("1:47");
  });
});

describe("the composer's decisions", () => {
  const key = (key: string, extra: { shiftKey?: boolean; isComposing?: boolean } = {}) => ({
    key,
    shiftKey: extra.shiftKey ?? false,
    isComposing: extra.isComposing ?? false,
  });

  test("Escape cancels and Enter finishes a dictation under way; other keys and phases pass", () => {
    for (const phase of ["starting", "recording", "finishing"] as const) {
      expect(dictationKeyAction(key("Escape"), phase)).toBe("cancel");
      expect(dictationKeyAction(key("Enter"), phase)).toBe("finish");
    }
    expect(dictationKeyAction(key("Enter", { shiftKey: true }), "recording")).toBeNull();
    expect(dictationKeyAction(key("Enter", { isComposing: true }), "recording")).toBeNull();
    expect(dictationKeyAction(key("Escape", { isComposing: true }), "recording")).toBeNull();
    expect(dictationKeyAction(key("a"), "recording")).toBeNull();
    for (const phase of ["idle", "cancelled", "error"] as const) {
      expect(dictationKeyAction(key("Escape"), phase)).toBeNull();
      expect(dictationKeyAction(key("Enter"), phase)).toBeNull();
    }
  });

  test("another chat or a disabled composer cancels, except once Finish was pressed", () => {
    for (const phase of ["starting", "recording"] as const) {
      expect(dictationContextAction(phase, true, false)).toBe("cancel");
      expect(dictationContextAction(phase, false, true)).toBe("cancel");
      expect(dictationContextAction(phase, false, false)).toBeNull();
    }
    // Finish was pressed: the text lands in the chat the dictation started in.
    expect(dictationContextAction("finishing", true, true)).toBeNull();
    // Nothing under way: the next dictation belongs to the chat now shown.
    expect(dictationContextAction("idle", true, false)).toBe("rebind");
    expect(dictationContextAction("cancelled", true, true)).toBe("rebind");
    expect(dictationContextAction("idle", false, true)).toBeNull();
  });
});

describe("the first-press explainer and the language pack", () => {
  function memoryStorage() {
    const values = new Map<string, string>();
    return {
      values,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    };
  }
  const throwing = {
    getItem: (): string | null => {
      throw new Error("blocked");
    },
    setItem: (): void => {
      throw new Error("blocked");
    },
  };

  test("the first press explains until seen; a press while starting cancels; none while recording", () => {
    for (const phase of ["idle", "cancelled", "error"] as const) {
      expect(dictationPressAction(phase, false)).toBe("explain");
      expect(dictationPressAction(phase, true)).toBe("start");
    }
    expect(dictationPressAction("starting", false)).toBe("cancel");
    expect(dictationPressAction("starting", true)).toBe("cancel");
    expect(dictationPressAction("recording", true)).toBeNull();
    expect(dictationPressAction("finishing", false)).toBeNull();
  });

  test("seen is one storage key, read back by another page's flag over the same storage", () => {
    const storage = memoryStorage();
    const intro = createDictationIntro(() => storage);
    expect(intro.seen()).toBe(false);
    intro.markSeen();
    expect(intro.seen()).toBe(true);
    expect([...storage.values]).toEqual([[DICTATION_INTRO_STORAGE_KEY, "1"]]);
    expect(createDictationIntro(() => storage).seen()).toBe(true);
    expect(createDictationIntro(() => memoryStorage()).seen()).toBe(false);
  });

  test("storage that throws, whose accessor throws, or that is absent keeps seen for the page", () => {
    const sources = [
      () => throwing,
      () => {
        throw new Error("SecurityError");
      },
      () => undefined,
    ];
    for (const source of sources) {
      const intro = createDictationIntro(source);
      expect(intro.seen()).toBe(false);
      expect(() => intro.markSeen()).not.toThrow();
      expect(intro.seen()).toBe(true);
    }
  });

  test("the on-device switch: on while the pack is there or coming, off and usable to download it", () => {
    const shown = (status: SpeechAvailability | null, onDevice: boolean, installing = false) =>
      onDeviceSwitch(dictationEngine(status, onDevice), onDevice, installing);
    expect(shown("available", true)).toEqual({
      checked: true,
      usable: true,
      description: "Audio stays on this device.",
    });
    expect(shown("available", false)).toMatchObject({ checked: false, usable: true });
    expect(shown("downloadable", true)).toEqual({
      checked: false,
      usable: true,
      description: "Downloads a language pack first.",
    });
    expect(shown("downloadable", true, true)).toEqual({
      checked: true,
      usable: true,
      description: "Downloading the language pack…",
    });
    expect(shown("downloading", true)).toMatchObject({ checked: true });
    for (const status of ["unavailable", null] as const)
      expect(shown(status, true)).toEqual({
        checked: false,
        usable: false,
        description: "Not available in this browser.",
      });
  });

  test("the on-device preference is on unless stored off, and holds for the page without storage", () => {
    const stored = new Map<string, string>();
    const storage = {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
    };
    const preference = createDictationOnDevice(() => storage);
    expect(preference.on()).toBe(true);
    preference.set(false);
    expect(stored.get(DICTATION_ON_DEVICE_STORAGE_KEY)).toBe("0");
    expect(createDictationOnDevice(() => storage).on()).toBe(false);
    const blocked = createDictationOnDevice(() => {
      throw new Error("blocked");
    });
    expect(blocked.on()).toBe(true);
    blocked.set(false);
    expect(blocked.on()).toBe(false);
  });

  test("the pack offers a download, shows progress while installing or downloading, else nothing", () => {
    expect(dictationPackAction(dictationEngine("downloadable"), false)).toBe("offer");
    expect(dictationPackAction(dictationEngine("downloadable"), true)).toBe("downloading");
    expect(dictationPackAction(dictationEngine("downloading"), false)).toBe("downloading");
    expect(dictationPackAction(dictationEngine("available"), false)).toBeNull();
    expect(dictationPackAction(dictationEngine(null), false)).toBeNull();
    expect(engineAudioText(dictationEngine("downloadable"), true)).toMatch(
      /Download the language/u,
    );
    expect(engineAudioText(dictationEngine("downloading"), false)).toBe(
      "Audio is sent to the browser's speech service.",
    );
    expect(engineAudioText(dictationEngine("available"), false)).toBe(
      "Audio stays on this device.",
    );
  });

  test("words count as finalised when the session's final text grows, not for interim words", () => {
    const recording = run([
      { type: "start", at: 0 },
      { type: "session-start", at: 10 },
    ]).state;
    const heard = dictationStep(recording, {
      type: "result",
      results: [interim("make it")],
    }).state;
    expect(finalisedWords(recording, heard)).toBe(false);
    const fixed = dictationStep(heard, { type: "result", results: [final("make it")] }).state;
    expect(finalisedWords(heard, fixed)).toBe(true);
    const same = dictationStep(fixed, {
      type: "result",
      results: [final("make it"), interim("blue")],
    }).state;
    expect(finalisedWords(fixed, same)).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// The session over a fake recognizer
// ---------------------------------------------------------------------------------------------

class FakeRecognition implements SpeechRecognitionLike {
  static instances: FakeRecognition[] = [];
  static status: SpeechAvailability | undefined;
  static installed: { langs: readonly string[]; processLocally?: boolean }[] = [];
  static installResult = true;
  static installThrows = false;
  /** `available()` never answers. */
  static hangs = false;
  static checks = 0;
  lang = "";
  continuous = false;
  interimResults = false;
  processLocally?: boolean;
  onstart: SpeechRecognitionLike["onstart"] = null;
  onresult: SpeechRecognitionLike["onresult"] = null;
  onerror: SpeechRecognitionLike["onerror"] = null;
  onend: SpeechRecognitionLike["onend"] = null;
  starts = 0;
  calls: string[] = [];
  constructor() {
    FakeRecognition.instances.push(this);
  }
  static available = (): Promise<SpeechAvailability> => {
    FakeRecognition.checks += 1;
    if (FakeRecognition.hangs) return new Promise(() => {});
    return FakeRecognition.status === undefined
      ? Promise.reject(new Error("no"))
      : Promise.resolve(FakeRecognition.status);
  };
  static install = (options: { langs: readonly string[]; processLocally?: boolean }) => {
    if (FakeRecognition.installThrows) throw new Error("no activation");
    FakeRecognition.installed.push(options);
    return Promise.resolve(FakeRecognition.installResult);
  };
  start(): void {
    this.starts += 1;
    this.calls.push("start");
  }
  stop(): void {
    this.calls.push("stop");
  }
  abort(): void {
    this.calls.push("abort");
  }
  began(): void {
    this.onstart?.(new Event("start"));
  }
  results(...results: { transcript: string; isFinal: boolean }[]): void {
    const event: SpeechResultEventLike = {
      resultIndex: 0,
      results: Object.assign(
        results.map((result) =>
          Object.assign([{ transcript: result.transcript }], { isFinal: result.isFinal }),
        ),
        {},
      ),
    };
    this.onresult?.(event);
  }
  fails(error: string): void {
    this.onerror?.({ error });
  }
  ends(): void {
    this.onend?.(new Event("end"));
  }
}

const sessions: DictationSession[] = [];

function session(
  options: { meter?: boolean | "fails" | "deferred"; onDevice?: () => boolean } = {},
) {
  const commits: string[] = [];
  const snapshots: DictationSnapshot[] = [];
  const meter = { opened: 0, closed: 0, resolve: [] as (() => void)[] };
  const created = createDictationSession({
    recognition: FakeRecognition,
    lang: "en-GB",
    meter:
      options.meter === undefined || options.meter === false
        ? undefined
        : {
            open: () => {
              meter.opened += 1;
              if (options.meter === "fails") return Promise.reject(new Error("denied"));
              const opened = {
                size: 4,
                read: (into: Float32Array) => into.fill(0.3),
                close: () => {
                  meter.closed += 1;
                },
              };
              if (options.meter === "deferred")
                return new Promise<typeof opened>((resolve) => {
                  meter.resolve.push(() => resolve(opened));
                });
              return Promise.resolve(opened);
            },
          },
    ...(options.onDevice === undefined ? {} : { onDevice: options.onDevice }),
    update: (snapshot) => snapshots.push(snapshot),
    commit: (text) => commits.push(text),
  });
  sessions.push(created);
  const last = () => snapshots.at(-1) ?? created.snapshot();
  return { session: created, commits, last, meter, snapshots };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

describe("the dictation session", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeRecognition.instances = [];
    FakeRecognition.status = undefined;
    FakeRecognition.installed = [];
    FakeRecognition.installResult = true;
    FakeRecognition.installThrows = false;
    FakeRecognition.hangs = false;
    FakeRecognition.checks = 0;
  });
  afterEach(() => {
    for (const created of sessions.splice(0)) created.dispose();
    vi.useRealTimers();
  });

  test("starts continuous with interim results in the page language; on-device when available", async () => {
    FakeRecognition.status = "available";
    const { session: dictation, last } = session();
    dictation.start();
    await flush();
    const [recognizer] = FakeRecognition.instances;
    expect(recognizer).toMatchObject({
      lang: "en-GB",
      continuous: true,
      interimResults: true,
      processLocally: true,
      starts: 1,
    });
    expect(last().engine.where).toBe("device");
  });

  test("no available() leaves the browser default; Finish appends the words once", async () => {
    const { session: dictation, commits, last } = session();
    dictation.start();
    await flush();
    const recognizer = FakeRecognition.instances[0]!;
    expect(recognizer.processLocally).toBeUndefined();
    recognizer.began();
    recognizer.results({ transcript: "make it", isFinal: true });
    recognizer.ends();
    expect(recognizer.starts).toBe(2);
    recognizer.began();
    recognizer.results({ transcript: "blue", isFinal: false });
    expect(last().state.phase).toBe("recording");
    dictation.finish();
    expect(recognizer.calls.at(-1)).toBe("stop");
    recognizer.results({ transcript: "blue", isFinal: true });
    recognizer.ends();
    expect(commits).toEqual(["make it blue"]);
    expect(last().state.phase).toBe("idle");
  });

  test("a recognizer failing in a loop stops with an error instead of spinning", async () => {
    const { session: dictation, commits, last } = session();
    dictation.start();
    await flush();
    const recognizer = FakeRecognition.instances[0]!;
    for (let attempt = 0; attempt < 10 && last().state.phase !== "error"; attempt += 1) {
      recognizer.fails("network");
      recognizer.ends();
    }
    expect(recognizer.starts).toBe(FAILURE_LIMIT);
    expect(last().state.phase).toBe("error");
    expect(last().message).toEqual({
      tone: "error",
      text: dictationFailureText("network", "en-GB"),
    });
    expect(commits).toEqual([]);
  });

  test("Cancel aborts, keeps nothing and closes the microphone meter", async () => {
    const { session: dictation, commits, meter, last } = session({ meter: true });
    dictation.start();
    await flush();
    const recognizer = FakeRecognition.instances[0]!;
    recognizer.began();
    await flush();
    expect(meter.opened).toBe(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(last().levels).toHaveLength(WAVEFORM_DOTS);
    recognizer.results({ transcript: "scrap this", isFinal: true });
    dictation.cancel();
    recognizer.ends();
    expect(recognizer.calls.at(-1)).toBe("abort");
    expect(commits).toEqual([]);
    expect(meter.closed).toBe(1);
    expect(last().levels).toBe(QUIET_WAVEFORM);
  });

  test("a meter that cannot open leaves the bars flat and dictation goes on", async () => {
    const { session: dictation, commits, meter, last } = session({ meter: "fails" });
    dictation.start();
    await flush();
    const recognizer = FakeRecognition.instances[0]!;
    recognizer.began();
    await vi.advanceTimersByTimeAsync(500);
    expect(meter.opened).toBe(1);
    expect(last().levels).toBe(QUIET_WAVEFORM);
    recognizer.results({ transcript: "still works", isFinal: true });
    dictation.finish();
    recognizer.ends();
    expect(commits).toEqual(["still works"]);
  });

  test("the time limit finishes the dictation, keeps the text and says so", async () => {
    const { session: dictation, commits, last } = session();
    dictation.start();
    await flush();
    const recognizer = FakeRecognition.instances[0]!;
    recognizer.began();
    recognizer.results({ transcript: "a long thought", isFinal: true });
    await vi.advanceTimersByTimeAsync((DICTATION_LIMIT_SECONDS - 1) * 1_000);
    expect(last().elapsedSeconds).toBe(DICTATION_LIMIT_SECONDS - 1);
    expect(last().state.phase).toBe("recording");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(last().state.phase).toBe("finishing");
    // The recognizer never answers the stop: the timeout keeps the text.
    await vi.advanceTimersByTimeAsync(FINISH_TIMEOUT_MS);
    expect(commits).toEqual(["a long thought"]);
    expect(last().message).toEqual({ tone: "notice", text: LIMIT_NOTICE });
  });

  test("dispose cancels a running dictation; a start cancelled during its check starts nothing", async () => {
    const first = session();
    first.session.start();
    first.session.cancel();
    await flush();
    expect(FakeRecognition.instances).toHaveLength(0);
    first.session.start();
    await flush();
    const recognizer = FakeRecognition.instances[0]!;
    recognizer.began();
    first.session.dispose();
    expect(recognizer.calls.at(-1)).toBe("abort");
    expect(first.commits).toEqual([]);
  });

  test("the pack offer installs for the page language in the click, then checks again", async () => {
    FakeRecognition.status = "downloadable";
    const { session: dictation, last } = session();
    await flush();
    expect(last().engine.pack).toBe("offer");
    FakeRecognition.status = "available";
    dictation.install();
    expect(FakeRecognition.installed).toEqual([{ langs: ["en-GB"], processLocally: true }]);
    expect(last().installing).toBe(true);
    await flush();
    expect(last().installing).toBe(false);
    expect(last().engine.where).toBe("device");
  });

  test("with the on-device preference off it dictates through the service; refresh applies a change", async () => {
    FakeRecognition.status = "available";
    let onDevice = false;
    const { session: dictation, last } = session({ onDevice: () => onDevice });
    dictation.start();
    await flush();
    expect(FakeRecognition.instances[0]!.processLocally).toBeUndefined();
    expect(last().engine).toMatchObject({ where: "service", local: "available" });
    dictation.cancel();
    onDevice = true;
    dictation.refresh();
    await flush();
    expect(last().engine.where).toBe("device");
  });

  test("a result that finalises words marks the newest dot, which scrolls left with the levels", async () => {
    const { session: dictation, last } = session({ meter: true });
    dictation.start();
    await flush();
    const recognizer = FakeRecognition.instances[0]!;
    recognizer.began();
    await vi.advanceTimersByTimeAsync(WAVEFORM_STEP_MS * 2);
    recognizer.results({ transcript: "make it", isFinal: false });
    expect(last().levels.some((dot) => dot.word)).toBe(false);
    recognizer.results({ transcript: "make it", isFinal: true });
    expect(last().levels.at(-1)!.word).toBe(true);
    await vi.advanceTimersByTimeAsync(WAVEFORM_STEP_MS);
    expect(last().levels.at(-2)!.word).toBe(true);
    expect(last().levels.at(-1)!.word).toBe(false);
    // The same final words again finalise nothing new.
    recognizer.results({ transcript: "make it", isFinal: true });
    expect(last().levels.filter((dot) => dot.word)).toHaveLength(1);
    dictation.cancel();
    expect(last().levels).toBe(QUIET_WAVEFORM);
  });

  test("a failed install says so and keeps the browser's service", async () => {
    FakeRecognition.status = "downloadable";
    FakeRecognition.installResult = false;
    const { session: dictation, last } = session();
    await flush();
    dictation.install();
    await flush();
    expect(last().message?.tone).toBe("error");
    expect(last().message?.text).toMatch(/en-GB/u);
    expect(last().engine.where).toBe("service");
  });
});

describe("the dictation session: starting, timers and the page", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeRecognition.instances = [];
    FakeRecognition.status = undefined;
    FakeRecognition.installed = [];
    FakeRecognition.installResult = true;
    FakeRecognition.installThrows = false;
    FakeRecognition.hangs = false;
    FakeRecognition.checks = 0;
  });
  afterEach(() => {
    for (const created of sessions.splice(0)) created.dispose();
    vi.useRealTimers();
  });

  test("an available() that never answers falls back to the browser default after the timeout", async () => {
    FakeRecognition.hangs = true;
    const { session: dictation, last } = session();
    dictation.start();
    await vi.advanceTimersByTimeAsync(AVAILABILITY_TIMEOUT_MS - 1);
    expect(FakeRecognition.instances).toHaveLength(0);
    expect(last().state.phase).toBe("starting");
    await vi.advanceTimersByTimeAsync(1);
    const [recognizer] = FakeRecognition.instances;
    expect(recognizer?.starts).toBe(1);
    expect(recognizer?.processLocally).toBeUndefined();
    expect(last().engine.where).toBe("service");
  });

  test("a press while starting cancels: the late engine answer starts nothing", async () => {
    FakeRecognition.hangs = true;
    const { session: dictation, last } = session();
    dictation.start();
    await vi.advanceTimersByTimeAsync(300);
    dictation.cancel();
    expect(last().state.phase).toBe("cancelled");
    await vi.advanceTimersByTimeAsync(AVAILABILITY_TIMEOUT_MS);
    expect(FakeRecognition.instances).toHaveLength(0);
  });

  test("Finish while starting cancels and starts no recognizer", async () => {
    const { session: dictation, commits, last } = session();
    dictation.start();
    dictation.finish();
    await flush();
    expect(last().state.phase).toBe("cancelled");
    expect(FakeRecognition.instances).toHaveLength(0);
    expect(commits).toEqual([]);
  });

  test("a start() that throws on restart fails with the text so far kept", async () => {
    const { session: dictation, commits, last } = session();
    dictation.start();
    await flush();
    const recognizer = FakeRecognition.instances[0]!;
    recognizer.began();
    recognizer.results({ transcript: "keep this", isFinal: true });
    recognizer.start = () => {
      throw new Error("InvalidStateError");
    };
    recognizer.ends();
    expect(last().state.phase).toBe("error");
    expect(last().message?.text).toBe(dictationFailureText("start-failed", "en-GB"));
    expect(commits).toEqual(["keep this"]);
  });

  test("slow failures stop after the limit with the last error, not at the time limit", async () => {
    const { session: dictation, last, commits } = session();
    dictation.start();
    await flush();
    const recognizer = FakeRecognition.instances[0]!;
    for (let attempt = 0; attempt < 10 && last().state.phase !== "error"; attempt += 1) {
      recognizer.began();
      await vi.advanceTimersByTimeAsync(2_000);
      recognizer.fails("network");
      recognizer.ends();
    }
    expect(recognizer.starts).toBe(FAILURE_LIMIT);
    expect(last().message).toEqual({
      tone: "error",
      text: dictationFailureText("network", "en-GB"),
    });
    expect(commits).toEqual([]);
  });

  test("the time limit with nothing heard ends quietly: no notice that text is in the message", async () => {
    const { session: dictation, commits, last } = session();
    dictation.start();
    await flush();
    FakeRecognition.instances[0]!.began();
    await vi.advanceTimersByTimeAsync(DICTATION_LIMIT_SECONDS * 1_000 + FINISH_TIMEOUT_MS);
    expect(last().state.phase).toBe("idle");
    expect(commits).toEqual([]);
    expect(last().message).toBeNull();
  });

  test("a recognizer that ends inside stop() commits once; the old finish timer leaves the next dictation alone", async () => {
    const { session: dictation, commits, last } = session();
    dictation.start();
    await flush();
    const first = FakeRecognition.instances[0]!;
    first.stop = () => first.ends();
    first.began();
    first.results({ transcript: "one", isFinal: true });
    dictation.finish();
    expect(commits).toEqual(["one"]);
    dictation.start();
    await flush();
    const second = FakeRecognition.instances[1]!;
    second.began();
    second.results({ transcript: "two", isFinal: false });
    // The second Finish waits on its recognizer when the first one's timer would have fired.
    await vi.advanceTimersByTimeAsync(FINISH_TIMEOUT_MS - 100);
    dictation.finish();
    await vi.advanceTimersByTimeAsync(200);
    expect(last().state.phase).toBe("finishing");
    expect(second.calls).toEqual(["start", "stop"]);
    expect(commits).toEqual(["one"]);
    await vi.advanceTimersByTimeAsync(FINISH_TIMEOUT_MS);
    expect(commits).toEqual(["one", "two"]);
  });

  test("one dictation per page: starting another cancels the first, whose late abort changes nothing", async () => {
    const a = session();
    const b = session();
    a.session.start();
    await flush();
    const first = FakeRecognition.instances[0]!;
    first.began();
    first.results({ transcript: "from a", isFinal: true });
    b.session.start();
    expect(a.last().state.phase).toBe("cancelled");
    expect(first.calls.at(-1)).toBe("abort");
    first.fails("aborted");
    first.ends();
    await flush();
    const second = FakeRecognition.instances[1]!;
    second.began();
    expect(b.last().state.phase).toBe("recording");
    expect(first.starts).toBe(1);
    expect(a.commits).toEqual([]);
  });

  test("an aborted from elsewhere ends the dictation with its text instead of restarting", async () => {
    const { session: dictation, commits, last } = session();
    dictation.start();
    await flush();
    const recognizer = FakeRecognition.instances[0]!;
    recognizer.began();
    recognizer.results({ transcript: "said so far", isFinal: true });
    recognizer.fails("aborted");
    recognizer.ends();
    expect(recognizer.starts).toBe(1);
    expect(last().state.phase).toBe("idle");
    expect(commits).toEqual(["said so far"]);
  });

  test("a dictation finishing when the composer goes away still commits", async () => {
    const { session: dictation, commits, snapshots } = session();
    dictation.start();
    await flush();
    const recognizer = FakeRecognition.instances[0]!;
    recognizer.began();
    recognizer.results({ transcript: "pressed finish", isFinal: true });
    dictation.finish();
    dictation.dispose();
    const shown = snapshots.length;
    recognizer.ends();
    expect(commits).toEqual(["pressed finish"]);
    expect(snapshots).toHaveLength(shown);

    const silent = session();
    silent.session.start();
    await flush();
    const unanswered = FakeRecognition.instances[1]!;
    unanswered.began();
    unanswered.results({ transcript: "never answered", isFinal: false });
    silent.session.finish();
    silent.session.dispose();
    await vi.advanceTimersByTimeAsync(FINISH_TIMEOUT_MS);
    expect(silent.commits).toEqual(["never answered"]);
  });

  test("a meter that opens after cancel, finish or a new start is closed at once", async () => {
    for (const end of ["cancel", "finish", "restart"] as const) {
      FakeRecognition.instances = [];
      const { session: dictation, meter, last } = session({ meter: "deferred" });
      dictation.start();
      await flush();
      FakeRecognition.instances[0]!.began();
      expect(meter.opened).toBe(1);
      if (end === "cancel") dictation.cancel();
      else if (end === "finish") dictation.finish();
      else {
        dictation.cancel();
        dictation.start();
        await flush();
      }
      meter.resolve[0]!();
      await flush();
      expect(meter.closed).toBe(1);
      await vi.advanceTimersByTimeAsync(500);
      expect(last().levels).toBe(QUIET_WAVEFORM);
      dictation.dispose();
    }
  });

  test("an install() that throws in the click says so", async () => {
    FakeRecognition.status = "downloadable";
    FakeRecognition.installThrows = true;
    const { session: dictation, last } = session();
    await flush();
    dictation.install();
    await flush();
    expect(last().installing).toBe(false);
    expect(last().message?.tone).toBe("error");
    expect(last().engine.pack).toBe("offer");
  });

  test("a pack that is downloading is checked again until it arrives, and not after dispose", async () => {
    FakeRecognition.status = "downloading";
    const { session: dictation, last } = session();
    await flush();
    expect(last().engine.pack).toBe("downloading");
    expect(FakeRecognition.checks).toBe(1);
    await vi.advanceTimersByTimeAsync(PACK_POLL_MS);
    expect(FakeRecognition.checks).toBe(2);
    FakeRecognition.status = "available";
    await vi.advanceTimersByTimeAsync(PACK_POLL_MS);
    expect(last().engine).toMatchObject({ where: "device", pack: null });
    await vi.advanceTimersByTimeAsync(PACK_POLL_MS * 3);
    expect(FakeRecognition.checks).toBe(3);

    FakeRecognition.status = "downloading";
    const other = session();
    await flush();
    const before = FakeRecognition.checks;
    other.session.dispose();
    await vi.advanceTimersByTimeAsync(PACK_POLL_MS * 3);
    expect(FakeRecognition.checks).toBe(before);
    dictation.dispose();
  });
});

describe("waveform levels", () => {
  test("digital silence stays flat; speech above the room's floor rises, then falls gently", () => {
    const levels = createLevelMeter();
    const window = (amplitude: number) => new Float32Array(256).fill(amplitude);
    let shown = levels.sample(window(0)).map((dot) => dot.level);
    expect(shown).toHaveLength(WAVEFORM_DOTS);
    expect(shown.every((level) => level === 0)).toBe(true);
    for (let index = 0; index < 5; index += 1)
      shown = levels.sample(window(0.001)).map((dot) => dot.level);
    expect(shown.at(-1)).toBe(0);
    shown = levels.sample(window(0.3)).map((dot) => dot.level);
    const peak = shown.at(-1)!;
    expect(peak).toBeGreaterThan(0.5);
    expect(peak).toBeLessThanOrEqual(1);
    shown = levels.sample(window(0.001)).map((dot) => dot.level);
    expect(shown.at(-1)).toBeLessThan(peak);
    expect(shown.at(-1)).toBeGreaterThan(0);
    expect(shown.at(-2)).toBe(peak);
  });

  test("sustained speech stays above the floor; quieter speech shows lower bars", () => {
    const levels = createLevelMeter();
    const window = (amplitude: number) => new Float32Array(256).fill(amplitude);
    levels.sample(window(0.001));
    let shown = 0;
    // Three seconds of steady speech: the floor creeps up, but the bars stay full.
    for (let step = 0; step < 40; step += 1) shown = levels.sample(window(0.1)).at(-1)!.level;
    expect(shown).toBeGreaterThan(0.95);
    // A pause brings the floor back to the room at once; a quieter voice then fills less of a bar.
    for (let step = 0; step < 20; step += 1) levels.sample(window(0.001));
    for (let step = 0; step < 20; step += 1) shown = levels.sample(window(0.006)).at(-1)!.level;
    expect(shown).toBeGreaterThan(0.1);
    expect(shown).toBeLessThan(0.6);
  });

  test("a word mark lands on the newest dot, keeps its level and scrolls out with it", () => {
    const levels = createLevelMeter();
    const window = new Float32Array(256).fill(0.2);
    const level = levels.sample(window).at(-1)!.level;
    const marked = levels.markWord();
    expect(marked.at(-1)).toEqual({ level, word: true });
    expect(marked.filter((dot) => dot.word)).toHaveLength(1);
    expect(levels.markWord()).toBe(marked);
    let shown = levels.sample(window);
    expect(shown.at(-1)!.word).toBe(false);
    expect(shown.at(-2)).toEqual({ level, word: true });
    for (let step = 2; step < WAVEFORM_DOTS; step += 1) shown = levels.sample(window);
    expect(shown[0]!.word).toBe(true);
    shown = levels.sample(window);
    expect(shown.some((dot) => dot.word)).toBe(false);
  });
});
