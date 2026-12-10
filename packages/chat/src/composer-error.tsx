// The card composer's error (a refused send, the chat's context or a pick), shown above its
// toolbar so the pickers and buttons keep their row. With `dismiss`, a Dismiss button at its end
// clears it through the host.
//
// Example: "KST_CONVERSATION_REQUEST_FAILED: the conversation request failed (transport): prompt
// failed: prompt request not sent: Failed to fetch" shows "The conversation request failed
// (transport): prompt failed: …" with the code on a muted line under it.
import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";

import { Button } from "@karst/catalog";
import { X } from "@karst/catalog/icons";

/** A leading diagnostic code split from the message, which starts upper case. */
export function composerErrorParts(message: string): {
  readonly code: string | null;
  readonly text: string;
} {
  const coded = /^(KST_[A-Z0-9_]+):\s*(.*)$/su.exec(message.trim());
  const text = (coded?.[2] ?? message).trim();
  return {
    code: coded?.[1] ?? null,
    text: text === "" ? (coded?.[1] ?? "") : `${text[0]!.toUpperCase()}${text.slice(1)}`,
  };
}

export function ComposerError(props: {
  readonly message: string;
  /** Clears the error where it is kept (the host's). */
  readonly dismiss?: (() => void) | undefined;
}): JSX.Element {
  const parts = () => composerErrorParts(props.message);
  return (
    <div
      role="alert"
      data-conversation-error="composer"
      class="mb-1.5 flex items-start gap-2 rounded-lg bg-destructive/8 px-2.5 py-2 text-xs text-destructive"
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
        class="mt-px size-3.5 shrink-0"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="M12 8v4" />
        <path d="M12 16h.01" />
      </svg>
      <div class="min-w-0 flex-1 space-y-0.5">
        <p class="break-words leading-snug">{parts().text}</p>
        <Show when={parts().code !== parts().text ? parts().code : null}>
          {(code) => (
            <p class="truncate font-mono text-[10px] leading-snug text-destructive/70">{code()}</p>
          )}
        </Show>
      </div>
      <Show when={props.dismiss !== undefined}>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Dismiss"
          data-conversation-action="dismiss-error"
          class="-my-1 -me-1.5 rounded-full text-destructive/70 hover:bg-destructive/10 hover:text-destructive"
          onClick={() => props.dismiss?.()}
        >
          <X />
        </Button>
      </Show>
    </div>
  );
}
