// The composer's dictation in the card Helm mounts (chat's `ChatCardComposer`), each row on a fake
// SpeechRecognition that plays a script once its mic is pressed (the rows press it themselves) and
// a fake microphone meter for the waveform: idle on this device and through the browser's speech
// service, the first-press explainer, the Additional settings popover's "Dictate on this device"
// switch with its language-pack download, recording with live words (the words not final yet dimmed;
// the dots added as words were finalised in the primary colour), the countdown near the 2-minute
// limit, the limit notice, and each error. Rows other than the explainer's count it as seen.
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import type { JSX } from "@solidjs/web";
import { For, onCleanup, onSettled } from "solid-js";

import { ChatCardComposer } from "@karst/chat/chat";
import { ChatProvider, type ChatController } from "@karst/chat/chat-controller";
import { createClassifierFormInput } from "@karst/chat/classifier-question-form";
import { chatComposerStore } from "@karst/chat/composer-store";
import type {
  ChatDictationOptions,
  DictationIntro,
  SpeechAvailability,
  SpeechRecognitionClass,
  SpeechRecognitionLike,
  VoiceMeterSource,
} from "@karst/chat/chat";
import { initialHelmState } from "@karst/chat/state";
import { HELM_OVERLAY_MARKS } from "./helm-theme";

const meta = { title: "Helm/Dictation", parameters: { layout: "fullscreen" } } satisfies Meta;

export default meta;

const SPOKEN = "make the header sticky and use the brand colour for the buttons";

/** What the fake recognizer does once started. */
type Script =
  /** Words arrive one by one; all but the last `interim` become final, then it listens on. With
   * `skewSeconds` the clock holds that far into the recording. */
  | {
      readonly kind: "words";
      readonly text: string;
      readonly interim: number;
      readonly skewSeconds?: number;
    }
  /** An error, then the session ends. */
  | { readonly kind: "error"; readonly code: string }
  /** Every session ends as soon as it starts. */
  | { readonly kind: "ends" }
  /** Words, then the clock jumps past the limit and the recognizer answers the stop. */
  | { readonly kind: "limit"; readonly text: string };

interface Row {
  readonly title: string;
  readonly status?: SpeechAvailability;
  readonly script?: Script;
  readonly draft?: string;
  readonly install?: "succeeds" | "fails";
  /** The explainer is unseen: the first press opens it. */
  readonly unseen?: boolean;
  /** Opens the explainer (pressing the mic) or the Additional settings popover on render. */
  readonly open?: "explainer" | "settings";
}

/** The explainer's seen flag for one row, kept for the row's life. */
function rowIntro(seen: boolean): DictationIntro {
  return {
    seen: () => seen,
    markSeen: () => {
      seen = true;
    },
  };
}

/** A row's clock: real time plus `skew`, or held at `frozen` (a countdown row stays put). */
interface Clock {
  skew: number;
  frozen?: number;
}

/**
 * A `setTimeout` whose pending calls are cancelled when the calling owner (the row's composer) is
 * disposed, so a story switched away from mid-script plays nothing more.
 */
function ownedTimeouts(): (ms: number, run: () => void) => void {
  const disposed = new AbortController();
  onCleanup(() => disposed.abort());
  return (ms, run) => {
    const id = setTimeout(run, ms);
    disposed.signal.addEventListener("abort", () => clearTimeout(id), { once: true });
  };
}

/** A recognizer class for one row: `available()` answers `status` and `start()` plays `script`. */
function fakeRecognition(row: Row, clock: Clock): SpeechRecognitionClass {
  let status = row.status;
  const later = ownedTimeouts();
  class Fake implements SpeechRecognitionLike {
    lang = "";
    continuous = false;
    interimResults = false;
    processLocally?: boolean;
    onstart: SpeechRecognitionLike["onstart"] = null;
    onresult: SpeechRecognitionLike["onresult"] = null;
    onerror: SpeechRecognitionLike["onerror"] = null;
    onend: SpeechRecognitionLike["onend"] = null;
    private results: { transcript: string; isFinal: boolean }[] = [];
    private emit(): void {
      const list = this.results.map((result) =>
        Object.assign([{ transcript: result.transcript }], { isFinal: result.isFinal }),
      );
      this.onresult?.({ resultIndex: 0, results: list });
    }
    private speak(text: string, interim: number, done?: () => void): void {
      const words = text.split(" ");
      const fixed = words.length - interim;
      words.forEach((word, index) => {
        later(120 + index * 140, () => {
          const heard = words.slice(0, index + 1);
          this.results =
            index + 1 <= fixed
              ? [{ transcript: heard.join(" "), isFinal: false }]
              : [
                  { transcript: words.slice(0, fixed).join(" "), isFinal: true },
                  { transcript: ` ${heard.slice(fixed).join(" ")}`, isFinal: false },
                ];
          this.emit();
          if (index === words.length - 1) done?.();
        });
      });
    }
    start(): void {
      const script = row.script;
      later(80, () => {
        if (script?.kind === "error") {
          this.onerror?.({ error: script.code });
          this.onend?.(new Event("end"));
          return;
        }
        if (script?.kind === "ends") {
          this.onend?.(new Event("end"));
          return;
        }
        this.onstart?.(new Event("start"));
        if (script?.kind === "words") {
          if (script.skewSeconds !== undefined)
            clock.frozen = Date.now() + script.skewSeconds * 1_000;
          this.speak(script.text, script.interim);
        }
        if (script?.kind === "limit")
          this.speak(script.text, 0, () => {
            clock.skew = 125_000;
          });
      });
    }
    stop(): void {
      later(150, () => {
        this.results = this.results.map((result) => ({ ...result, isFinal: true }));
        this.emit();
        this.onend?.(new Event("end"));
      });
    }
    abort(): void {
      later(0, () => this.onend?.(new Event("end")));
    }
    static available = row.status === undefined ? undefined : async () => status!;
    static install =
      row.install === undefined
        ? undefined
        : (): Promise<boolean> =>
            new Promise((resolve) => {
              status = "downloading";
              later(2_500, () => {
                if (row.install === "succeeds") status = "available";
                else status = "downloadable";
                resolve(row.install === "succeeds");
              });
            });
  }
  return Fake as unknown as SpeechRecognitionClass;
}

/** Speech-like loudness: syllables over a quiet room. */
const fakeMeter: VoiceMeterSource = {
  open: async () => ({
    size: 256,
    read(into) {
      const t = performance.now();
      const speaking = Math.sin(t / 900) > -0.85;
      const amplitude = speaking
        ? 0.004 + 0.2 * Math.abs(Math.sin(t / 110) * 0.7 + Math.sin(t / 47) * 0.4)
        : 0.004;
      for (let index = 0; index < into.length; index += 1)
        into[index] = amplitude * Math.sin(index * 0.7 + t);
    },
    close() {},
  }),
};

function controller(key: object): ChatController {
  return {
    log: () => undefined,
    conversationId: () => "story-dictation",
    connected: () => true,
    unresolved: () => null,
    state: () => initialHelmState,
    queue: () => initialHelmState.queue,
    closed: () => false,
    draftKey: () => key,
    stoppable: () => false,
    submit: async () => ({ ok: true, queued: false }),
    stop: async () => ({ ok: true }),
    command: async (command) => ({
      ok: false,
      failure: { kind: "transport", requestId: null, command: command.type, message: "story" },
    }),
    classifierInput: createClassifierFormInput(),
    pageUnavailable: "The story has no application page.",
    overlayMarks: HELM_OVERLAY_MARKS,
  };
}

function Composer(props: { readonly row: Row }): JSX.Element {
  const key = {};
  if (props.row.draft !== undefined)
    chatComposerStore().update(key, (draft) => ({ ...draft, text: props.row.draft! }));
  const clock: Clock = { skew: 0 };
  const options: ChatDictationOptions = {
    recognition: fakeRecognition(props.row, clock),
    meter: fakeMeter,
    lang: "en-US",
    now: () => clock.frozen ?? Date.now() + clock.skew,
    intro: rowIntro(props.row.unseen !== true),
  };
  let box: HTMLDivElement | undefined;
  onSettled(() => {
    const action =
      props.row.open === "settings"
        ? "message-settings"
        : props.row.script !== undefined || props.row.open === "explainer"
          ? "dictate"
          : null;
    if (action === null) return;
    const timer = setTimeout(
      () => box?.querySelector<HTMLElement>(`[data-conversation-action="${action}"]`)?.click(),
      100,
    );
    return () => clearTimeout(timer);
  });
  return (
    <div ref={(element) => (box = element)} style={{ width: "26rem" }}>
      <ChatProvider controller={controller(key)}>
        <ChatCardComposer
          label="Send a message"
          placeholder="Send a message…"
          class="px-3 pt-2.5 pb-3"
          dictation={options}
        />
      </ChatProvider>
    </div>
  );
}

function Rows(props: { readonly rows: readonly Row[] }): JSX.Element {
  return (
    <main style={{ display: "grid", gap: "20px", padding: "24px" }}>
      <For each={props.rows}>
        {(row) => (
          <section style={{ display: "grid", gap: "8px" }} aria-label={row.title}>
            <span class="text-xs text-muted-foreground">{row.title}</span>
            <Composer row={row} />
          </section>
        )}
      </For>
    </main>
  );
}

/** The mic at rest: its tooltip says where the audio goes. */
export const Idle: StoryObj<typeof meta> = {
  render: () => (
    <Rows
      rows={[
        { title: "On this device (pack installed)", status: "available" },
        { title: "Browser's speech service (no available(), as Safari)" },
      ]}
    />
  ),
};

/**
 * The first press in a browser: the explainer over the mic. Start dictating or the download marks
 * it seen; pressing away leaves it unseen, so the next press opens it again.
 */
export const Explainer: StoryObj<typeof meta> = {
  render: () => (
    <Rows
      rows={[
        {
          title: "Language pack offered (opened on render)",
          status: "downloadable",
          install: "succeeds",
          unseen: true,
          open: "explainer",
          script: { kind: "words", text: SPOKEN, interim: 2 },
        },
        {
          title: "On this device — press the mic",
          status: "available",
          unseen: true,
        },
        {
          title: "Language pack downloading — press the mic",
          status: "downloading",
          unseen: true,
        },
      ]}
    />
  ),
};

/** The Additional settings popover's "Dictate on this device" switch, which downloads the pack. */
export const Settings: StoryObj<typeof meta> = {
  render: () => (
    <Rows
      rows={[
        {
          title: "Pack missing (opened on render) — turn on Dictate on this device",
          status: "downloadable",
          install: "succeeds",
          open: "settings",
        },
        {
          title: "Pack download fails — open Additional settings, turn the switch on",
          status: "downloadable",
          install: "fails",
        },
        { title: "Language pack downloading — open Additional settings", status: "downloading" },
        { title: "On this device — open Additional settings, turn it off", status: "available" },
      ]}
    />
  ),
};

/** Recording: the pill, the waveform and the live words over the draft. */
export const Recording: StoryObj<typeof meta> = {
  render: () => (
    <Rows
      rows={[
        {
          title: "Recording with live words (the last ones not final yet)",
          status: "available",
          script: { kind: "words", text: SPOKEN, interim: 3 },
        },
        {
          title: "Recording after a draft",
          script: { kind: "words", text: SPOKEN, interim: 2 },
          draft: "Quick change on the landing page:",
        },
        {
          title: "Recording, 13 seconds left",
          script: { kind: "words", text: SPOKEN, interim: 2, skewSeconds: 107 },
        },
        {
          title: "Recording, 7 seconds left",
          script: { kind: "words", text: SPOKEN, interim: 2, skewSeconds: 113 },
        },
        {
          title: "Stopped at the 2-minute limit",
          script: { kind: "limit", text: "and keep it on mobile" },
          draft: "Make the header sticky",
        },
      ]}
    />
  ),
};

/** Each failure, in the composer's error slot. */
export const Errors: StoryObj<typeof meta> = {
  render: () => (
    <Rows
      rows={[
        {
          title: "Microphone blocked (not-allowed)",
          script: { kind: "error", code: "not-allowed" },
        },
        {
          title: "Speech recognition not allowed (service-not-allowed)",
          script: { kind: "error", code: "service-not-allowed" },
        },
        {
          title: "No microphone (audio-capture)",
          script: { kind: "error", code: "audio-capture" },
        },
        {
          title: "No speech service, as in Brave (network, every session)",
          script: { kind: "error", code: "network" },
        },
        {
          title: "Language not supported",
          script: { kind: "error", code: "language-not-supported" },
        },
        { title: "Sessions that end at once", script: { kind: "ends" } },
      ]}
    />
  ),
};
