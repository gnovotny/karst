// The chat's element picks and its two switches: `ChatPicks` is the "Select element" trigger,
// whose picks land as chips in the composer's input at its caret (`composer-chips.ts`);
// `ChatPageContext` is the "Include page context" switch and `ChatAppUse` the "Agent can use the
// app" switch (the composer card's Additional settings; not in `karst/chat`). All read the chat's
// picks model (`picks-model.ts`) and the composer sends what they hold. Where the page offers no
// picks (no running project application, a standalone panel, a chat without a conversation yet) the
// trigger is disabled and says why; the page-context switch likewise, and the app-use switch in a
// standalone panel only. With runtime tracking off both work: a pick has
// its source unavailable, and the switch notes that automatic context is the route and title only.
// The pieces (`PickButton`, `PicksReason`) let the Helm panel place them in its composer's slots;
// `ChatPicks` is them in one arrangement. A chat that mounts neither sends no chips: its composer
// refuses a draft holding them.
//
// Example: `<ChatRoot conversation={chat}><ChatComposer toolbar={<><ChatPicks /><ChatPageContext /></>} /></ChatRoot>`.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import {
  IconButton,
  SwitchControl,
  SwitchDescription,
  SwitchLabel,
  SwitchRoot,
  SwitchThumb,
} from "@karst/catalog";
import { Show } from "solid-js";

import type { ChatMarks } from "./chat";
import { useChat } from "./chat-controller";
import type { ChipMarks } from "./composer-chips";
import { PickPopover } from "./pick-popover";

/** Attributes a host adds to the picks' elements and chips (Helm's `data-helm-*` marks). */
export interface ChatPicksMarks extends ChipMarks {
  /** The "Select element" trigger. */
  readonly select?: ChatMarks;
  /** The line saying why nothing can be picked. */
  readonly reason?: ChatMarks;
}

/**
 * "Select element": starts the page's picker for this chat (or stops it); disabled with the reason
 * where nothing can be picked. It holds the popover of the picked element.
 */
export function PickButton(props: { readonly marks?: ChatPicksMarks }): JSX.Element {
  const { controller, picks } = useChat("ChatPicks");
  picks.mountPicks();
  // A chat that never reads a page (`pageUnavailable`) shows no button and no reason. Its picks part
  // stays mounted: chips from elsewhere ("Ask about this") still send.
  if (controller.pageUnavailable !== undefined) return null;
  const tip = (): string =>
    picks.pickUnavailable() ?? (picks.selecting() ? "ESC to cancel" : "Select (CTRL)");
  return (
    <>
      <IconButton
        variant="ghost"
        class="rounded-full aria-pressed:bg-accent aria-pressed:text-foreground"
        label="Select element"
        tooltip={tip()}
        tooltipMarks={controller.overlayMarks}
        data-conversation-action="select-element"
        {...props.marks?.select}
        disabled={picks.pickUnavailable() !== null}
        aria-pressed={picks.selecting() ? "true" : "false"}
        onPointerEnter={() => picks.refresh()}
        onFocus={() => picks.refresh()}
        onClick={() => picks.select()}
      >
        {/* Lucide's crosshair, as Helm's Structure Pick (`helm-icons.tsx`); a dot marks selecting. */}
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0" />
          <path d="M22 12h-4" />
          <path d="M6 12H2" />
          <path d="M12 6V2" />
          <path d="M12 22v-4" />
          <Show when={picks.selecting()}>
            <path d="M10 12a2 2 0 1 0 4 0a2 2 0 1 0-4 0" fill="currentColor" />
          </Show>
        </svg>
      </IconButton>
      <PickPopover />
    </>
  );
}

/** Why nothing can be picked now; nothing while a pick can start, or in a chat that reads no page. */
export function PicksReason(props: {
  readonly marks?: ChatPicksMarks;
  /** Its class; a muted line of small text by default. */
  readonly class?: string;
}): JSX.Element {
  const { controller, picks } = useChat("ChatPicks");
  if (controller.pageUnavailable !== undefined) return null;
  return (
    <Show when={picks.pickUnavailable()}>
      {(reason) => (
        <span
          data-conversation-picks-reason=""
          {...props.marks?.reason}
          class={props.class ?? "text-xs text-muted-foreground"}
        >
          {reason()}
        </span>
      )}
    </Show>
  );
}

export interface ChatPicksProps {
  /** Attributes on the picks' elements (Helm's marks). */
  readonly marks?: ChatPicksMarks;
}

/**
 * "Select element" (hold Ctrl to pick while the composer was the page's last focused one): each
 * pick opens a popover that attaches it as a chip at the composer's caret, or with a comment on the
 * draft's last line. A chip shows stale once its node renders other
 * source, and Send then asks to select it again. Disabled with the reason where nothing can be picked.
 */
export function ChatPicks(props: ChatPicksProps = {}): JSX.Element {
  return (
    <div data-conversation-pick-controls="" class="flex flex-wrap items-center gap-2">
      <PickButton marks={props.marks} />
      <PicksReason marks={props.marks} />
    </div>
  );
}

export interface ChatPageContextProps {
  /** Attributes on the switch's root and its reason line. */
  readonly marks?: { readonly switch?: ChatMarks; readonly reason?: ChatMarks };
}

/**
 * "Include page context": while on, each message of this chat carries the current page (route,
 * mounted components and their visible text). Picks are sent either way. Disabled with the reason
 * where the page offers no context; with runtime tracking off, the route and title only.
 */
export function ChatPageContext(props: ChatPageContextProps = {}): JSX.Element {
  const { picks } = useChat("ChatPageContext");
  picks.mountPageContext();
  const reason = (): string | null => {
    const page = picks.availability();
    return page.kind === "unavailable"
      ? page.reason
      : page.tracking
        ? null
        : "Tracking is off: route and title only.";
  };
  const available = (): boolean => picks.availability().kind === "available";
  return (
    <SwitchRoot
      checked={available() && picks.includePageContext()}
      onChange={(on: boolean) => picks.setIncludePageContext(on)}
      disabled={!available()}
      data-conversation-page-context=""
      {...props.marks?.switch}
      class="space-y-2"
      onPointerEnter={() => picks.refresh()}
    >
      <div class="flex items-center justify-between gap-3">
        <SwitchLabel>Include page context</SwitchLabel>
        <SwitchControl>
          <SwitchThumb />
        </SwitchControl>
      </div>
      <SwitchDescription class="text-xs text-muted-foreground">
        Send the current page with each message.
      </SwitchDescription>
      <Show when={reason()}>
        {(text) => (
          <p
            data-conversation-page-context-reason=""
            {...props.marks?.reason}
            class="truncate text-xs text-muted-foreground"
            title={text()}
          >
            {text()}
          </p>
        )}
      </Show>
    </SwitchRoot>
  );
}

export interface ChatAppUseProps {
  /** Attributes on the switch's root. */
  readonly marks?: { readonly switch?: ChatMarks };
}

/**
 * "Agent can use the app": while off, each message of this chat says so, and the agent's
 * `app_observe` and `app_act` calls of the turn it starts refuse. On by default. Disabled, off, with
 * the reason in a chat that reads no page (a standalone panel): no app there to use.
 */
export function ChatAppUse(props: ChatAppUseProps = {}): JSX.Element {
  const { controller, picks } = useChat("ChatAppUse");
  picks.mountAppUse();
  const unavailable = controller.pageUnavailable;
  return (
    <SwitchRoot
      checked={unavailable === undefined && picks.appUse()}
      onChange={(on: boolean) => picks.setAppUse(on)}
      disabled={unavailable !== undefined}
      data-conversation-app-use=""
      {...props.marks?.switch}
      class="space-y-2"
    >
      <div class="flex items-center justify-between gap-3">
        <SwitchLabel>Agent can use the app</SwitchLabel>
        <SwitchControl>
          <SwitchThumb />
        </SwitchControl>
      </div>
      <SwitchDescription class="text-xs text-muted-foreground">
        Let the agent see and use this tab.
      </SwitchDescription>
      <Show when={unavailable}>
        {(text) => (
          <p
            data-conversation-app-use-reason=""
            class="truncate text-xs text-muted-foreground"
            title={text()}
          >
            {text()}
          </p>
        )}
      </Show>
    </SwitchRoot>
  );
}
