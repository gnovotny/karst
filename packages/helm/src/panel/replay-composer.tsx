// Replay mode's composer (`replay-mode.ts`), in the composer's place while the replay plays (D26),
// shaped as the composer card (`ChatCardComposer`): the same padding and field per place (Studio's
// card, the dock's card on the screen edge or floating, the folded dock's bare field), the next
// recorded prompt read-only where the input is, and the control row. Left: the composer's Attach,
// model pill (the recorded model's id, without its provider) and Additional settings, disabled. Right: the speed (1x, 2x, 4x;
// D10), the Autoplay switch (on by default; "Speed" and "Autoplay turns" where the composer is
// 36rem wide or more; `@max-xl:hidden`, not `hidden @xl:inline`: an app's unlayered `.hidden` beats
// Helm's layered query) and, in Send's place, Play, or Pause while the replay
// moves on by itself (`replayPlayButton`). Autoplay starts only with Play; until then a halo pings
// around Play. The prompt's text is muted: it is not editable.
//
// In the dock's horizontal chat it rests as the composer card does (`fold.rest`, `createCardRest`):
// the first row of its prompt, or of its "Playing…" or "Paused." line, shows above the sheet's edge
// with Play or Pause raised into it, its halo with it. Nothing in it holds it up but an open menu:
// Play, the one thing a waiting prompt or a held question needs, stays in that row, and Speed and
// Autoplay are settings, reached under the pointer.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.
import type { JSX } from "@solidjs/web";
import {
  Button,
  Callout,
  IconButton,
  ShimmerText,
  SwitchControl,
  SwitchLabel,
  SwitchRoot,
  SwitchThumb,
  Tabs,
  TabsList,
  TabsTrigger,
} from "@karst/catalog";
import { EllipsisVertical, Paperclip } from "@karst/catalog/icons";
import { CARD_REST_ROW_CLASS, createCardRest, type ChatCardRestState } from "@karst/chat/card-rest";
import { CARD_FIELD_CLASS, FOLDED_FIELD_CLASS } from "@karst/chat/chat";
import { MODEL_PILL_CLASS, ModelPillContent } from "@karst/chat/model-picker";
import { createSignal, For, Show, untrack } from "solid-js";

import type { DockComposerFold } from "./helm-dock";
import { HelmIcon } from "./helm-icons";
import { REPLAY_SPEEDS, speedLabel } from "./replay-model";
import type { ReplayMode, ReplayModeNotice } from "./replay-mode";

export function ReplayComposer(props: {
  readonly replay: ReplayMode;
  /** The dock's fold, as Helm's composer takes it; none in Studio. */
  readonly fold?: DockComposerFold | undefined;
  /** Play sent a prompt: the log follows again. */
  readonly onSent?: (() => void) | undefined;
}): JSX.Element {
  const playing = () => {
    const phase = props.replay.phase();
    return phase.kind === "playing" ? phase : null;
  };
  const folded = (): boolean => props.fold?.folded() === true;
  const button = () => props.replay.button();
  /** Play shows (before the first Play, paused, or a prompt waiting): a halo pings around it. */
  const beckons = (): boolean => button().kind === "play" && button().enabled;
  const play = (): void => {
    const sends = props.replay.canSend();
    props.replay.play();
    if (sends) props.onSent?.();
  };
  const label = (): string => {
    const shown = playing();
    if (button().kind === "pause") return "Pause";
    if (props.replay.paused()) return "Resume";
    return shown === null ? "Play" : `Play turn ${String(shown.turn)} of ${String(shown.turns)}`;
  };
  // The host's resting state, read once: the dock keeps one for the bar's life.
  const rest = untrack(() => props.fold?.rest);
  const restState = (): ChatCardRestState =>
    rest === undefined || folded() ? "off" : rest.state();
  const [row, setRow] = createSignal<HTMLDivElement | undefined>(undefined, { ownedWrite: true });
  // The prompt or its "Playing…" line, and Play's box.
  let line: HTMLElement | undefined;
  let action: HTMLElement | undefined;
  const bar =
    rest === undefined
      ? undefined
      : createCardRest({
          state: restState,
          box: rest.box,
          report: rest.report,
          anchor: row,
          field: (controls) => controls.parentElement,
          first: () => line,
          below: row,
          action: () => action,
          mayRest: () => true,
        });
  return (
    <div
      data-helm-replay=""
      data-helm-replay-held={props.replay.held().length > 0 ? "" : undefined}
      class={
        props.fold === undefined
          ? "@container px-3 pt-2.5 pb-[calc(0.75rem+env(safe-area-inset-bottom))]"
          : folded()
            ? "@container min-w-0 flex-1 px-1"
            : "@container px-3 pt-2.5"
      }
    >
      <div
        class={
          folded()
            ? FOLDED_FIELD_CLASS
            : props.fold !== undefined && props.fold.floating?.() !== true
              ? `${CARD_FIELD_CLASS} rounded-b-none border-b-0! pb-[calc(0.5rem+env(safe-area-inset-bottom))]`
              : CARD_FIELD_CLASS
        }
      >
        <Show
          when={playing()?.prompt}
          fallback={
            <p
              ref={(element: HTMLElement) => {
                line = element;
              }}
              class="chat-text-input -mt-2 min-h-12 px-2 pt-3.5 pb-1 text-muted-foreground"
            >
              {/* The ellipsis as three dots that brighten in turn, without the light's sweep. */}
              <Show when={!props.replay.paused()} fallback="Paused.">
                <ShimmerText active={false} class="text-muted-foreground">
                  Playing…
                </ShimmerText>
              </Show>
            </p>
          }
        >
          {(prompt) => (
            <p
              ref={(element: HTMLElement) => {
                line = element;
              }}
              data-helm-replay-prompt=""
              aria-label="Next prompt"
              class="chat-text-input -mt-2 max-h-[10.5rem] min-h-12 overflow-y-auto px-2 pt-3.5 pb-1 whitespace-pre-wrap break-words text-foreground/70"
            >
              {prompt()}
            </p>
          )}
        </Show>
        <div
          ref={(element: HTMLDivElement) => {
            if (rest !== undefined) setRow(element);
          }}
          class={
            folded()
              ? "relative z-[1] flex items-center gap-1.5"
              : restState() === "off"
                ? "relative z-[1] flex flex-wrap items-center gap-1.5"
                : CARD_REST_ROW_CLASS
          }
        >
          <IconButton variant="ghost" class="rounded-full" label="Attach images or files" disabled>
            <Paperclip />
          </IconButton>
          <Show when={props.replay.recordedModel()}>
            {(model) => (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                class={MODEL_PILL_CLASS}
                data-helm-replay-model=""
                aria-label={`${model()}, the recorded model`}
                title={model()}
                disabled
              >
                <ModelPillContent
                  name={model().slice(model().lastIndexOf("/") + 1)}
                  level={null}
                  placeholder=""
                  open={false}
                  opens="up"
                />
              </Button>
            )}
          </Show>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            class="rounded-full"
            aria-label="Additional settings"
            disabled
          >
            <EllipsisVertical />
          </Button>
          <div class="ms-auto flex items-center gap-2.5">
            <span class="flex items-center gap-1.5">
              <span aria-hidden="true" class="text-xs text-muted-foreground @max-xl:hidden">
                Speed
              </span>
              <Tabs
                value={String(props.replay.speed())}
                onChange={(next: string) => {
                  const speed = Number(next);
                  if (speed !== props.replay.speed()) props.replay.setSpeed(speed);
                }}
              >
                <TabsList
                  aria-label="Speed"
                  class="grid w-fit grid-cols-3 p-[3px] [&>[role=presentation]]:top-[3px] [&>[role=presentation]]:h-6"
                >
                  <For each={REPLAY_SPEEDS}>
                    {(speed) => (
                      <TabsTrigger
                        value={String(speed)}
                        class="h-6 px-2 text-xs"
                        data-helm-replay-speed={String(speed)}
                      >
                        {speedLabel(speed)}
                      </TabsTrigger>
                    )}
                  </For>
                </TabsList>
              </Tabs>
            </span>
            <SwitchRoot
              checked={props.replay.autoplay()}
              onChange={(on: boolean) => props.replay.setAutoplay(on)}
              data-helm-action="replay-autoplay"
              class="flex items-center gap-1.5"
            >
              <SwitchLabel class="text-xs font-normal text-muted-foreground">
                Autoplay<span class="@max-xl:hidden"> turns</span>
              </SwitchLabel>
              <SwitchControl>
                <SwitchThumb />
              </SwitchControl>
            </SwitchRoot>
            {/* Resting, Play rises into the first row with its halo (`createCardRest`). */}
            <span
              ref={(element: HTMLElement) => {
                action = element;
              }}
              data-chat-card-rest-action=""
              style={bar?.actionStyle()}
              class={["relative flex shrink-0", bar?.actionClass() ?? ""]}
            >
              <Show when={beckons()}>
                <span
                  aria-hidden="true"
                  data-helm-replay-beckon=""
                  class="pointer-events-none absolute inset-0 rounded-full bg-primary/40 motion-safe:animate-ping"
                />
              </Show>
              <Button
                type="button"
                variant="unstyled"
                size="icon-sm"
                data-helm-action={button().kind === "pause" ? "replay-pause" : "replay-play"}
                disabled={!button().enabled}
                aria-label={label()}
                title={label()}
                class="shrink-0 rounded-full bg-primary text-primary-foreground transition-[background-color,color,scale] duration-150 hover:opacity-90 active:scale-[0.94] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:bg-border disabled:text-muted-foreground disabled:opacity-100 disabled:active:scale-100"
                onClick={() => (button().kind === "pause" ? props.replay.setPaused(true) : play())}
              >
                <Show
                  when={button().kind === "pause"}
                  fallback={
                    <svg
                      viewBox="0 0 24 24"
                      fill="currentColor"
                      aria-hidden="true"
                      class="size-3.5"
                    >
                      <path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z" />
                    </svg>
                  }
                >
                  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" class="size-3.5">
                    <rect x="5" y="4" width="5" height="16" rx="1.5" />
                    <rect x="14" y="4" width="5" height="16" rx="1.5" />
                  </svg>
                </Show>
              </Button>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

/** A replay stop's notice above the composer's place, while the replay chat shows. */
export function ReplayNotice(props: { readonly notice: ReplayModeNotice }): JSX.Element {
  return (
    <div class="bg-sidebar px-3 pt-2">
      <Callout
        variant="warning"
        role="status"
        data-helm-replay-stopped={props.notice.stopped ? "" : undefined}
        data-helm-replay-trouble={props.notice.stopped ? undefined : ""}
        class="flex items-center gap-2 text-sm"
      >
        <HelmIcon name="triangle-alert" class="size-4 shrink-0" />
        <span class="min-w-0 flex-1">{props.notice.text}</span>
      </Callout>
    </div>
  );
}
