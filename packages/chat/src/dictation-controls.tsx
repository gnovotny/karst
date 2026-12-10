// Dictation in the composer, as controls: the mic, which widens into a recording bar (a 24-dot
// waveform, the time left near the limit, Cancel and Finish); the explainer that the first press in
// a browser opens over the mic instead of recording (the limit, the keys, where the audio goes,
// the language pack, Start); and the "Dictate on this device" switch in the Additional settings
// popover (on downloads the language pack when it is missing). `dictation-session.ts` runs the session, and
// `composer-input.tsx` draws the live words over the input.
//
// Example: the first press opens the explainer; Start dictating marks it seen and records; every
// later press records at once. Closing the explainer any other way leaves it unseen, so the next
// press opens it again.
//
// Motion: the slot springs from the mic's width to the bar's, a little wider while the time left
// shows (`gen-ui-style.mts` holds the widths and timings); the bar's content fades in once it has
// opened; each new level enters the waveform at the right while the older dots glide left. Cancel
// is a faint disc and Finish a solid one at the end. A dot added when the recognizer finalised
// words takes the primary colour. Nothing plays a sound, at the warning or at the limit.
//
// Class strings are static literals because the UI stylesheet generator reads this source text.

import type { JSX } from "@solidjs/web";
import {
  Button,
  Popover,
  PopoverContent,
  PopoverTitle,
  Spinner,
  SwitchControl,
  SwitchDescription,
  SwitchLabel,
  SwitchRoot,
  SwitchThumb,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@karst/catalog";
import { createEffect, createSignal, For, onCleanup, Show, type Accessor } from "solid-js";

import { Check, Mic, X } from "@karst/catalog/icons";
import {
  dictating,
  dictationPackAction,
  dictationPressAction,
  dictationWords,
  DICTATION_COUNTDOWN_SECONDS,
  DICTATION_LIMIT_SECONDS,
  DICTATION_LIMIT_TEXT,
  DICTATION_WARNING_SECONDS,
  engineAudioText,
  engineText,
  onDeviceSwitch,
  pageDictationOnDevice,
  formatDuration,
  pageDictationIntro,
  speechRecognitionOf,
  type DictationIntro,
  type DictationOnDevice,
  type DictationWords,
  type SpeechRecognitionClass,
} from "./dictation";
import {
  createDictationSession,
  type DictationMessage,
  type DictationSession,
  type DictationSnapshot,
  type VoiceMeterSource,
} from "./dictation-session";
import { WAVEFORM_STEP_MS, type VoiceLevel } from "./voice-levels";

/** What a host may set: the recognizer (null: no mic), the meter and the language. */
export interface ChatDictationOptions {
  readonly recognition?: SpeechRecognitionClass | null;
  readonly meter?: VoiceMeterSource;
  readonly lang?: string;
  /** The clock (a story's fast-forward); `Date.now` by default. */
  readonly now?: () => number;
  /** The explainer's seen flag; the page's (`localStorage`) by default. */
  readonly intro?: DictationIntro;
  /** The on-device preference; the page's (`localStorage`) by default. */
  readonly onDevice?: DictationOnDevice;
}

/**
 * The analyser's window in samples. At 48 kHz, 1,024 samples are about 21 ms, several voice
 * periods, so a window's power does not depend on where it happens to cut one.
 */
const ANALYSER_WINDOW = 1024;

/**
 * The page's microphone through an `AnalyserNode`. Each resource opened registers its release;
 * closing, or a failure part way, releases them newest first.
 */
export const microphoneMeter: VoiceMeterSource = {
  async open() {
    const releases: (() => void)[] = [];
    const releaseAll = (): void => {
      for (const release of releases.splice(0).reverse()) release();
    };
    try {
      const microphone = await navigator.mediaDevices.getUserMedia({ audio: true });
      releases.push(() => microphone.getTracks().forEach((track) => track.stop()));
      const context = new AudioContext();
      releases.push(() => void context.close());
      const analyser = new AnalyserNode(context, { fftSize: ANALYSER_WINDOW });
      new MediaStreamAudioSourceNode(context, { mediaStream: microphone }).connect(analyser);
      return {
        size: analyser.fftSize,
        read: (samples) => analyser.getFloatTimeDomainData(samples),
        close: releaseAll,
      };
    } catch (failure) {
      releaseAll();
      throw failure;
    }
  },
};

export interface ComposerDictation {
  readonly snapshot: Accessor<DictationSnapshot>;
  readonly session: DictationSession;
  /** The overlay's words while a dictation shows any. */
  readonly words: Accessor<DictationWords | null>;
  readonly active: Accessor<boolean>;
  /** The first-press explainer is open. */
  readonly explaining: Accessor<boolean>;
  /** The mic: cancels while starting, else starts, or opens the explainer (`dictationPressAction`). */
  press(): void;
  /** Closes the explainer, leaving it unseen. */
  dismissExplainer(): void;
  /** The explainer's Start: marks it seen, closes it and starts. */
  startFromExplainer(): void;
  /** The explainer's download, from its click (`install()` needs user activation): marks it seen. */
  installFromExplainer(): void;
  /** The on-device preference. */
  readonly onDevice: Accessor<boolean>;
  /**
   * Sets the preference, from the switch's click: on with the pack missing installs it there
   * (`install()` needs user activation), else the engine is asked again.
   */
  setOnDevice(on: boolean): void;
}

/**
 * A dictation for one composer, or null where the page has no recognizer (Firefox) or is not a
 * secure context. Disposed with its owner, which cancels a running dictation.
 */
export function createComposerDictation(
  options: ChatDictationOptions | undefined,
  commit: (text: string) => void,
): ComposerDictation | null {
  const recognition =
    options?.recognition !== undefined
      ? options.recognition
      : speechRecognitionOf(globalThis as unknown as Parameters<typeof speechRecognitionOf>[0]);
  if (recognition === null) return null;
  const pageNavigator = globalThis.navigator as Navigator | undefined;
  const preference = options?.onDevice ?? pageDictationOnDevice;
  const [onDevice, setOnDevice] = createSignal(preference.on(), { ownedWrite: true });
  // The session reports every change; it exists before the signal, so reports go through `relay`.
  let relay: (next: DictationSnapshot) => void = () => undefined;
  const session = createDictationSession({
    recognition,
    lang: options?.lang ?? pageNavigator?.language ?? "en-US",
    meter: options?.meter ?? (pageNavigator?.mediaDevices ? microphoneMeter : undefined),
    ...(options?.now === undefined ? {} : { now: options.now }),
    onDevice: () => preference.on(),
    update: (next) => relay(next),
    commit,
  });
  const [snapshot, setSnapshot] = createSignal(session.snapshot(), { ownedWrite: true });
  relay = (next) => setSnapshot(() => next);
  onCleanup(() => session.dispose());
  const intro = options?.intro ?? pageDictationIntro;
  const [explaining, setExplaining] = createSignal(false, { ownedWrite: true });
  const pressDoes = {
    cancel: () => session.cancel(),
    start: () => session.start(),
    explain: () => setExplaining(true),
  } as const;
  return {
    snapshot,
    session,
    words: () => dictationWords(snapshot().state),
    active: () => dictating(snapshot().state.phase),
    explaining,
    press: () => {
      const action = dictationPressAction(session.snapshot().state.phase, intro.seen());
      if (action !== null) pressDoes[action]();
    },
    dismissExplainer: () => setExplaining(false),
    startFromExplainer: () => {
      intro.markSeen();
      setExplaining(false);
      session.start();
    },
    installFromExplainer: () => {
      intro.markSeen();
      session.install();
    },
    onDevice,
    setOnDevice: (on) => {
      preference.set(on);
      setOnDevice(on);
      if (on && session.snapshot().engine.local === "downloadable") session.install();
      else session.refresh();
    },
  };
}

/**
 * Longest gap between two levels that still glides. Later than two driver steps (a throttled tab,
 * a busy main thread), a glide stretched over the gap would crawl, so the dots step instead; two
 * steps let a single late timer tick through.
 */
const GLIDE_LATE_MS = 2 * WAVEFORM_STEP_MS;

/** Slides `track` from one dot pitch right of its place back to it over one driver step. */
function glideOnePitch(track: HTMLElement): Animation | undefined {
  const dots = [...track.children].filter((dot) => dot instanceof HTMLElement);
  if (dots.length < 2) return undefined;
  // The mean pitch across the track, measured each time so it follows the font size.
  const pitch = (dots.at(-1)!.offsetLeft - dots[0]!.offsetLeft) / (dots.length - 1);
  return track.animate?.(
    { transform: [`translateX(${String(pitch)}px)`, "none"] },
    WAVEFORM_STEP_MS,
  );
}

/**
 * The waveform's scroll, run once per new level. A new level moves every dot one pitch left; the
 * track jumps one pitch right and glides back linearly over one driver step, so consecutive glides
 * read as one steady scroll. The first level, a late one, reduced motion, or a page that cannot
 * tell about motion step without a glide.
 */
export function createWaveformScroll(track: HTMLElement): () => void {
  const motionQuery = track.ownerDocument.defaultView?.matchMedia?.(
    "(prefers-reduced-motion: reduce)",
  );
  let previousAt: number | undefined;
  let glide: Animation | undefined;
  return () => {
    const at = performance.now();
    const onTime = previousAt !== undefined && at - previousAt <= GLIDE_LATE_MS;
    previousAt = at;
    glide?.cancel();
    glide = onTime && motionQuery?.matches === false ? glideOnePitch(track) : undefined;
  };
}

/** One level as a dot; `data-word` (a word was finalised with it) colours it. */
function LevelDot(props: { readonly level: VoiceLevel }): JSX.Element {
  return (
    <span
      class="voice-waveform-dot rounded-full"
      style={`--voice-level: ${String(props.level.level)}`}
      data-word={props.level.word ? "" : undefined}
    />
  );
}

/** The level dots, newest at the right; each new set of levels runs the scroll. */
function Waveform(props: { readonly levels: readonly VoiceLevel[] }): JSX.Element {
  let advance = (): void => undefined;
  createEffect(
    () => props.levels,
    () => advance(),
  );
  const attach = (track: HTMLSpanElement): void => {
    advance = createWaveformScroll(track);
  };
  return (
    <span aria-hidden="true" class="voice-waveform">
      <span class="voice-waveform-track" ref={attach}>
        <LevelDots trace={props.levels} />
      </span>
    </span>
  );
}

/** The dots by position: a new set of levels updates them in place, newest last. */
function LevelDots(props: { readonly trace: readonly VoiceLevel[] }): JSX.Element {
  const dot = (level: Accessor<VoiceLevel>): JSX.Element => <LevelDot level={level()} />;
  return (
    <For each={props.trace} keyed={false}>
      {dot}
    </For>
  );
}

/** The dictation's controls, for a host's marks. */
export type DictationAction =
  | "dictate"
  | "dictation-cancel"
  | "dictation-finish"
  | "dictation-on-device"
  | "dictation-pack"
  | "dictation-start";

type ActionMarks = (action: DictationAction) => Record<string, string> | undefined;

/**
 * The language pack: its download button (`install` runs in the click), its progress while this
 * composer installs it or the browser fetches it, or nothing once installed or not offered.
 */
function LanguagePack(props: {
  readonly snapshot: DictationSnapshot;
  readonly blocked: boolean;
  readonly install: () => void;
  readonly marks: Record<string, string> | undefined;
}): JSX.Element {
  const state = () => dictationPackAction(props.snapshot.engine, props.snapshot.installing);
  return (
    <>
      <Show when={state() === "offer"}>
        <Button
          type="button"
          size="xs"
          variant="secondary"
          data-conversation-action="dictation-pack"
          {...props.marks}
          title="Download the language pack to recognise speech on this device"
          disabled={props.blocked}
          onClick={() => props.install()}
        >
          Download
        </Button>
      </Show>
      <Show when={state() === "downloading"}>
        <p
          class="flex items-center gap-1.5 text-xs text-muted-foreground"
          data-conversation-dictation-pack="downloading"
          role="status"
        >
          <Spinner aria-hidden="true" />
          Downloading language pack…
        </p>
      </Show>
    </>
  );
}

/**
 * "Dictate on this device" in the composer's Additional settings popover: on recognises speech
 * locally, first downloading the language pack where it is missing; off uses the browser's speech
 * service. Disabled where the browser recognises nothing locally.
 */
export function DictationSettings(props: {
  readonly dictation: ComposerDictation;
  readonly blocked: boolean;
  readonly marks?: ActionMarks;
}): JSX.Element {
  const shown = () =>
    onDeviceSwitch(
      props.dictation.snapshot().engine,
      props.dictation.onDevice(),
      props.dictation.snapshot().installing,
    );
  return (
    <SwitchRoot
      checked={shown().checked}
      onChange={(on: boolean) => props.dictation.setOnDevice(on)}
      disabled={props.blocked || !shown().usable}
      data-conversation-dictation-settings=""
      {...props.marks?.("dictation-on-device")}
      class="space-y-2"
    >
      <div class="flex items-center justify-between gap-3">
        <SwitchLabel>Dictate on this device</SwitchLabel>
        <SwitchControl>
          <SwitchThumb />
        </SwitchControl>
      </div>
      <SwitchDescription class="truncate text-xs text-muted-foreground">
        {shown().description}
      </SwitchDescription>
    </SwitchRoot>
  );
}

/** The limit as the bar shows it, `elapsed` seconds into a dictation. */
function limitReadout(elapsed: number): {
  readonly secondsLeft: number;
  readonly showsTimeLeft: boolean;
  readonly warns: boolean;
} {
  const secondsLeft = Math.max(0, DICTATION_LIMIT_SECONDS - elapsed);
  return {
    secondsLeft,
    showsTimeLeft: secondsLeft <= DICTATION_COUNTDOWN_SECONDS,
    warns: secondsLeft <= DICTATION_WARNING_SECONDS,
  };
}

/**
 * The mic and, while recording, the bar in its place, with the first-press explainer anchored to
 * that slot. `blocked`: the composer takes no dictation now. When the control holding the focus
 * leaves (the mic as the bar opens, the bar as it closes), `refocus` takes the focus.
 */
export function DictationControls(props: {
  readonly dictation: ComposerDictation;
  readonly blocked: boolean;
  readonly refocus: () => void;
  readonly marks?: ActionMarks;
  readonly overlayMarks?: Record<string, string>;
}): JSX.Element {
  const phase = () => props.dictation.snapshot().state.phase;
  const recording = () => phase() === "recording" || phase() === "finishing";
  const readout = () => limitReadout(props.dictation.snapshot().elapsedSeconds);
  let slot: HTMLDivElement | undefined;
  // Focus on nothing (the body) or inside the slot is lost when the branch swaps: once the swap
  // has happened, an unfocused page hands the focus to the input.
  const focusLost = (): boolean => {
    const owner = slot?.ownerDocument;
    const active = owner?.activeElement;
    return active == null || active === owner?.body;
  };
  let shownRecording = false;
  createEffect(recording, (now) => {
    if (now === shownRecording) return;
    shownRecording = now;
    if (!focusLost() && slot?.contains(slot.ownerDocument.activeElement) !== true) return;
    queueMicrotask(() => {
      if (focusLost()) props.refocus();
    });
  });
  return (
    <>
      <DictationExplainer
        dictation={props.dictation}
        blocked={props.blocked}
        anchor={() => slot}
        marks={props.marks}
        overlayMarks={props.overlayMarks}
      />
      <div
        class="voice-morph-slot"
        ref={(element) => (slot = element)}
        data-recording={recording() ? "" : undefined}
        data-countdown={recording() && readout().showsTimeLeft ? "" : undefined}
        data-conversation-dictation={phase()}
      >
        <Show
          when={recording()}
          fallback={
            <MicButton
              dictation={props.dictation}
              blocked={props.blocked}
              marks={props.marks}
              overlayMarks={props.overlayMarks}
            />
          }
        >
          <RecordingBar
            dictation={props.dictation}
            snapshot={props.dictation.snapshot()}
            readout={readout()}
            marks={props.marks}
          />
        </Show>
      </div>
    </>
  );
}

/**
 * The first-press explainer: the limit, the keys, where the audio goes, the language pack and
 * Start dictating. Closing it any other way leaves it unseen.
 */
function DictationExplainer(props: {
  readonly dictation: ComposerDictation;
  readonly blocked: boolean;
  readonly anchor: () => HTMLElement | undefined;
  readonly marks: ActionMarks | undefined;
  readonly overlayMarks: Record<string, string> | undefined;
}): JSX.Element {
  const snapshot = () => props.dictation.snapshot();
  const packOffered = () =>
    dictationPackAction(snapshot().engine, snapshot().installing) === "offer";
  return (
    <Popover
      open={props.dictation.explaining()}
      onOpenChange={(open: boolean) => open || props.dictation.dismissExplainer()}
      anchorRef={props.anchor}
      placement="top-end"
    >
      <PopoverContent
        {...props.overlayMarks}
        class="w-72 space-y-2 text-xs"
        data-conversation-dictation-intro=""
      >
        <PopoverTitle>Dictation</PopoverTitle>
        <p class="text-muted-foreground">{DICTATION_LIMIT_TEXT}</p>
        <p class="text-muted-foreground">
          Press Enter to finish or Esc to cancel. Dictated words wait in the draft until you send.
        </p>
        <p class="text-muted-foreground">{engineAudioText(snapshot().engine, packOffered())}</p>
        <LanguagePack
          snapshot={snapshot()}
          blocked={props.blocked}
          marks={props.marks?.("dictation-pack")}
          install={() => props.dictation.installFromExplainer()}
        />
        <div class="flex justify-end pt-1">
          <Button
            type="button"
            size="sm"
            data-conversation-action="dictation-start"
            {...props.marks?.("dictation-start")}
            disabled={props.blocked}
            onClick={() => props.dictation.startFromExplainer()}
          >
            <Mic />
            Start dictating
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/**
 * The mic with its tooltip. While the recognizer starts (its permission prompt may be open) it
 * shows a spinner, and a press cancels.
 */
function MicButton(props: {
  readonly dictation: ComposerDictation;
  readonly blocked: boolean;
  readonly marks: ActionMarks | undefined;
  readonly overlayMarks: Record<string, string> | undefined;
}): JSX.Element {
  const starting = () => props.dictation.snapshot().state.phase === "starting";
  const label = () =>
    starting()
      ? { spoken: "Cancel starting dictation", tip: "Starting… press to cancel" }
      : {
          spoken: engineText(props.dictation.snapshot().engine),
          tip: engineText(props.dictation.snapshot().engine),
        };
  return (
    <Tooltip placement="top">
      <TooltipTrigger
        as={(trigger: Record<string, unknown>) => (
          <Button variant="ghost" size="icon-sm" class="rounded-full" {...trigger} />
        )}
        type="button"
        data-conversation-action="dictate"
        {...props.marks?.("dictate")}
        aria-label={label().spoken}
        aria-busy={starting() ? "true" : undefined}
        aria-expanded={props.dictation.explaining() ? "true" : undefined}
        disabled={props.blocked}
        onClick={() => props.dictation.press()}
      >
        {starting() ? <Spinner aria-hidden="true" /> : <Mic />}
      </TooltipTrigger>
      <TooltipContent {...props.overlayMarks}>{label().tip}</TooltipContent>
    </Tooltip>
  );
}

/** The bar's colour, and the time left's, by whether the limit's warning shows. */
const BAR_TONE = {
  calm: {
    bar: "voice-recording-status flex h-8 w-full min-w-0 items-center gap-1 overflow-hidden rounded-full border-0 bg-foreground/6 ps-3 pe-1 text-muted-foreground",
    timeLeft: "shrink-0 text-xs text-foreground tabular-nums",
  },
  warning: {
    bar: "voice-recording-status flex h-8 w-full min-w-0 items-center gap-1 overflow-hidden rounded-full border-0 bg-foreground/6 ps-3 pe-1 text-warning-foreground",
    timeLeft: "shrink-0 text-xs text-warning-foreground tabular-nums",
  },
} as const;

/**
 * The recording bar: the waveform, the elapsed time for a reader, the time left near the limit
 * with its spoken warning, Cancel and Finish. Escape anywhere in it cancels.
 */
function RecordingBar(props: {
  readonly dictation: ComposerDictation;
  readonly snapshot: DictationSnapshot;
  readonly readout: ReturnType<typeof limitReadout>;
  readonly marks: ActionMarks | undefined;
}): JSX.Element {
  const tone = () => (props.readout.warns ? "warning" : "calm");
  const where = () =>
    props.snapshot.engine.where === "device"
      ? "on this device"
      : "with the browser's speech service";
  const cancelOnEscape = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      props.dictation.session.cancel();
    }
  };
  return (
    <fieldset
      aria-label={`Dictating ${where()}`}
      class={BAR_TONE[tone()].bar}
      data-tone={props.readout.warns ? "warning" : undefined}
      onKeyDown={cancelOnEscape}
    >
      <Waveform levels={props.snapshot.levels} />
      <ElapsedTime seconds={props.snapshot.elapsedSeconds} />
      <TimeLeft readout={props.readout} class={BAR_TONE[tone()].timeLeft} />
      <BarButton
        action="dictation-cancel"
        name="Cancel dictation"
        keyHint="Esc"
        marks={props.marks}
        class="grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground transition-[background-color,color,scale] duration-150 hover:bg-foreground/10 hover:text-foreground active:scale-[0.94] [&_svg]:size-3.5"
        onPress={() => props.dictation.session.cancel()}
      >
        <X />
      </BarButton>
      <BarButton
        action="dictation-finish"
        name="Finish dictation"
        keyHint="Enter"
        marks={props.marks}
        class="voice-recording-finish grid size-6 shrink-0 place-items-center rounded-full bg-foreground text-background transition-[background-color,scale] duration-150 hover:bg-foreground/84 active:scale-[0.94] [&_svg]:size-3.5"
        disabled={props.snapshot.state.phase === "finishing"}
        onPress={() => props.dictation.session.finish()}
      >
        <Check strokeWidth={3} />
      </BarButton>
    </fieldset>
  );
}

/** The elapsed time, for a screen reader only. */
function ElapsedTime(props: { readonly seconds: number }): JSX.Element {
  return (
    <time datetime={`PT${String(props.seconds)}S`} class="sr-only">
      {formatDuration(props.seconds)}
    </time>
  );
}

/**
 * The time left near the limit, and the status region that speaks the warning. The region is
 * there from the start, so a screen reader announces the warning when its text appears.
 */
function TimeLeft(props: {
  readonly readout: ReturnType<typeof limitReadout>;
  readonly class: string;
}): JSX.Element {
  return (
    <>
      <Show when={props.readout.showsTimeLeft}>
        <span class={props.class} aria-hidden="true">
          {formatDuration(props.readout.secondsLeft)}
        </span>
      </Show>
      <span role="status" class="sr-only">
        {props.readout.warns
          ? `${String(DICTATION_WARNING_SECONDS)} seconds of dictation left.`
          : ""}
      </span>
    </>
  );
}

/** One of the bar's round buttons, named with the key that does the same. */
function BarButton(props: {
  readonly action: DictationAction;
  readonly name: string;
  readonly keyHint: string;
  readonly marks: ActionMarks | undefined;
  readonly class: string;
  readonly disabled?: boolean;
  readonly onPress: () => void;
  readonly children: JSX.Element;
}): JSX.Element {
  return (
    <Button
      type="button"
      variant="unstyled"
      data-conversation-action={props.action}
      {...props.marks?.(props.action)}
      aria-label={props.name}
      title={`${props.name} (${props.keyHint})`}
      disabled={props.disabled}
      class={props.class}
      onClick={() => props.onPress()}
    >
      {props.children}
    </Button>
  );
}

/** How each notice tone is announced and coloured. */
const NOTICE_TONE = {
  error: {
    role: "alert",
    class: "inline-flex min-w-0 items-center gap-1 text-xs text-destructive",
  },
  notice: {
    role: "status",
    class: "inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground",
  },
} as const;

/**
 * The dictation's failure or limit notice, in the composer's error slot, with a Dismiss button
 * that clears it (`dismiss`).
 */
export function DictationNotice(props: {
  readonly message: DictationMessage | null;
  readonly dismiss: () => void;
}): JSX.Element {
  return (
    <Show when={props.message}>
      {(message) => (
        <span
          class={NOTICE_TONE[message().tone].class}
          role={NOTICE_TONE[message().tone].role}
          data-conversation-dictation-message={message().tone}
        >
          {/* It wraps in a wrapping row; a one-line row (the card's while its host offers a rest)
              passes down `whitespace-nowrap`, and the text ends in an ellipsis before Dismiss. */}
          <span class="min-w-0 overflow-hidden text-ellipsis">{message().text}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Dismiss"
            data-conversation-action="dismiss-dictation-message"
            class="-my-1 rounded-full text-inherit"
            onClick={() => props.dismiss()}
          >
            <X />
          </Button>
        </span>
      )}
    </Show>
  );
}
