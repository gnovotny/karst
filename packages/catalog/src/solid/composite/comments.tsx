import type { JSX } from "@solidjs/web";
import { For, Show, action, createSignal, flush } from "solid-js";

import { dateText, relativeTime } from "../lib/dates";
import { Button } from "../ui/button";
import { TextField, TextFieldTextArea } from "../ui/text-field";
import { ActionFailure } from "./action-failure";
import { EmptyState } from "./empty-state";
import { PersonAvatar } from "./person-avatar";

type CommentItem = {
  readonly id: string;
  readonly body: string;
  /** Hidden when null (auth off). */
  readonly author: string | null;
  /** The time is omitted when null. */
  readonly createdAt: Date | null;
};
type CommentsProps = {
  /** Posts one comment body. A rejection keeps the draft and shows an alert. */
  readonly onAdd: (body: string) => Promise<void>;
  /** Rendered in the given order. */
  readonly comments: readonly CommentItem[];
  readonly emptyText?: string;
  readonly placeholder?: string;
};

// Each row is an avatar with the author's initials, then a title line over the comment; the
// composer is a text area with its send button inside at the end, as the chat composer.
const Comments = (props: CommentsProps): JSX.Element => {
  const [draft, setDraft] = createSignal("");
  const [pending, setPending] = createSignal(false);
  const [failure, setFailure] = createSignal<string | undefined>();
  // The write runs inside a core action, so an exported app's Router refreshes from its answer.
  const add = action(function* (body: string) {
    yield props.onAdd(body);
  });
  const send = async (): Promise<void> => {
    const body = draft();
    if (body.trim() === "" || pending()) return;
    setPending(true);
    setFailure(undefined);
    // The action adopts this tick's writes until it settles: show them now.
    flush();
    try {
      await add(body);
      if (draft() === body) setDraft("");
    } catch (error) {
      setFailure(
        error instanceof Error && error.message !== ""
          ? error.message
          : "Could not post the comment.",
      );
    } finally {
      setPending(false);
    }
  };
  return (
    <div class="grid gap-4">
      <Show
        when={props.comments.length > 0}
        fallback={<EmptyState title={props.emptyText ?? "No comments yet."} />}
      >
        <ul class="grid gap-4">
          <For each={props.comments}>
            {(comment) => (
              <li class="flex gap-3">
                <Show when={comment.author}>{(author) => <PersonAvatar name={author()} />}</Show>
                <div class="grid min-w-0 flex-1 gap-0.5">
                  <Show when={comment.author !== null || comment.createdAt !== null}>
                    <p class="flex min-w-0 items-baseline gap-2">
                      <Show when={comment.author}>
                        {(author) => <span class="truncate text-sm font-medium">{author()}</span>}
                      </Show>
                      <Show when={comment.createdAt}>
                        {(at) => (
                          <time
                            class="shrink-0 text-xs text-muted-foreground"
                            datetime={at().toISOString()}
                            title={dateText(at(), false)}
                          >
                            {relativeTime(at())}
                          </time>
                        )}
                      </Show>
                    </p>
                  </Show>
                  <p class="whitespace-pre-wrap text-sm break-words">{comment.body}</p>
                </div>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <form
        class="grid gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <TextField value={draft()} onChange={setDraft} class="relative">
          <TextFieldTextArea
            aria-label="Add a comment"
            aria-keyshortcuts="Control+Enter Meta+Enter"
            placeholder={props.placeholder}
            class="pb-12"
            onKeyDown={(event: KeyboardEvent) => {
              if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.isComposing)
                return;
              event.preventDefault();
              void send();
            }}
          />
          <Button
            type="submit"
            size="sm"
            class="absolute bottom-2 end-2"
            disabled={draft().trim() === ""}
            loading={pending()}
          >
            Send
          </Button>
        </TextField>
        <Show when={failure()}>{(message) => <ActionFailure message={message()} />}</Show>
      </form>
    </div>
  );
};

export { Comments };
export type { CommentItem, CommentsProps };
