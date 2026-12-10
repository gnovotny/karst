// Pi's extension dialogs (confirm, select, input, editor), drawn as cards above the transcript.
//
// A card is a title row with a "Waiting for you" badge, a body chosen by the dialog's method, a
// line for a refused answer, and a footer of two actions with the main one last. Answering is one
// state, `sending`: the action on its way, or null. While it is set, the badge gives way to
// "Sending…", the pressed action shows its spinner and keeps the focus, and the other action
// waits. An answered dialog leaves `pendingUi` at once, so a card has no answered state.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import { Badge, Button, TextField, TextFieldInput, TextFieldTextArea } from "@karst/catalog";
import {
  createEffect,
  createSignal,
  createUniqueId,
  For,
  Match,
  onCleanup,
  onSettled,
  Show,
  Switch,
} from "solid-js";

import type { PiExtensionDialogRequest } from "@karst/chat/protocol";
import { composerNear } from "@karst/chat/questions";
import type { HelmBinding, HelmExtensionUiResponse } from "./use-helm";

/** What the dialogs need of the binding: its answer to Pi. */
type Respond = HelmBinding["respond"];
type Action = "submit" | "cancel";
type Failure = Extract<Awaited<ReturnType<Respond>>, { ok: false }>["failure"];

/** The first control a dialog offers: an option, its field, or else its main action. */
const FIRST_CONTROL = "[role='group'] button, input, textarea, [data-helm-dialog-action='submit']";

const focusFirstControl = (dialog: Element): void =>
  dialog.querySelector<HTMLElement>(FIRST_CONTROL)?.focus();

/** The line a refused answer shows, by the kind of refusal. */
function refusalText(failure: Failure): string {
  switch (failure.kind) {
    case "diagnostic":
      return `${failure.diagnostic.code}: ${failure.diagnostic.message}`;
    case "pi":
      return failure.error;
    default:
      return failure.message;
  }
}

/**
 * When a dialog leaves while it holds the focus, the focus goes to the next dialog still open, or
 * else to the composer, so it never drops to the page body (an answered question hands it on the
 * same way). Read before the card leaves the DOM, applied once it has.
 */
function passFocusOn(dialog: HTMLElement): void {
  const doc = dialog.ownerDocument;
  if (doc.activeElement === null || !dialog.contains(doc.activeElement)) return;
  const stack = dialog.parentElement;
  const composer = composerNear(dialog);
  queueMicrotask(() => {
    if (doc.activeElement !== null && doc.activeElement !== doc.body) return;
    const next = stack?.isConnected === true ? stack.querySelector("[role='dialog']") : null;
    if (next) focusFirstControl(next);
    else if (composer?.isConnected === true) composer.focus({ preventScroll: true });
  });
}

/** The answer a dialog's main action sends with `value`, or null while it has none to send. */
function mainAnswer(
  request: PiExtensionDialogRequest,
  value: string,
): HelmExtensionUiResponse | null {
  switch (request.method) {
    case "confirm":
      return { id: request.id, confirmed: true };
    case "select":
      return request.options.includes(value) ? { id: request.id, value } : null;
    case "input":
    case "editor":
      return { id: request.id, value };
    default:
      return null;
  }
}

function DialogCard(props: {
  readonly request: PiExtensionDialogRequest;
  readonly respond: Respond;
  readonly takesFocus: boolean;
}): JSX.Element {
  const request = (): PiExtensionDialogRequest => props.request;
  const [value, setValue] = createSignal(
    props.request.method === "editor" ? (props.request.prefill ?? "") : "",
  );
  const [sending, setSending] = createSignal<Action | null>(null);
  const [refusal, setRefusal] = createSignal<string | null>(null);
  let card: HTMLElement | undefined;

  createEffect(
    () => props.takesFocus && request().id,
    (focusKey) => {
      if (focusKey !== false) queueMicrotask(() => card && focusFirstControl(card));
    },
  );
  onCleanup(() => {
    if (card !== undefined) passFocusOn(card);
  });

  const send = async (response: HelmExtensionUiResponse): Promise<void> => {
    if (sending() !== null) return;
    const action: Action = "cancelled" in response ? "cancel" : "submit";
    // The options and the other action turn disabled while the answer is on its way, and a
    // disabled button would drop the focus to the page: a focused button hands it to the pressed
    // action, which stays enabled. A focused field stays enabled and keeps it.
    const focused = card?.ownerDocument.activeElement;
    const pressed = card?.querySelector<HTMLElement>(`[data-helm-dialog-action="${action}"]`);
    if (focused instanceof HTMLButtonElement && focused !== pressed && card?.contains(focused))
      pressed?.focus();
    setRefusal(null);
    setSending(action);
    const result = await props.respond(response);
    setSending(null);
    if (!result.ok) setRefusal(refusalText(result.failure));
  };
  const cancel = (): void => void send({ id: request().id, cancelled: true });
  const submit = (): void => {
    const answer = mainAnswer(request(), value());
    if (answer !== null) void send(answer);
  };

  return (
    <section
      ref={card}
      role="dialog"
      aria-label={request().title}
      aria-busy={sending() === null ? undefined : "true"}
      data-helm-dialog={request().method}
      data-request-id={request().id}
      class="flex w-full flex-col gap-[11px] rounded-[20px] bg-card px-[15px] pb-[11px] pt-[15px] text-sm text-card-foreground"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        cancel();
      }}
    >
      <header class="flex min-w-0 items-start gap-[11px]">
        <h3 class="min-w-0 flex-1 break-words text-base font-semibold tracking-tight">
          {request().title}
        </h3>
        <Show when={sending() === null}>
          <Badge variant="warning" role="status" class="shrink-0 gap-1.5">
            <span aria-hidden="true" class="size-1.5 rounded-full bg-current" />
            Waiting for you
          </Badge>
        </Show>
      </header>
      <DialogBody
        request={request()}
        value={value()}
        onValue={setValue}
        locked={sending() !== null}
        onSubmit={submit}
      />
      <Show when={refusal()}>
        {(text) => (
          <p role="alert" class="m-0 break-words text-xs text-destructive">
            {text()}
          </p>
        )}
      </Show>
      <footer class="flex min-w-0 flex-wrap items-center gap-[7px]">
        <Show when={sending() !== null}>
          <span role="status" class="text-xs text-muted-foreground">
            Sending…
          </span>
        </Show>
        <span class="ml-auto flex flex-wrap items-center justify-end gap-[7px]">
          <DialogAction
            action="cancel"
            sending={sending()}
            blocked={false}
            onPress={cancel}
            label="Cancel"
          />
          <DialogAction
            action="submit"
            sending={sending()}
            blocked={mainAnswer(request(), value()) === null}
            onPress={submit}
            label={request().method === "confirm" ? "Confirm" : "Submit"}
          />
        </span>
      </footer>
    </section>
  );
}

/**
 * One footer action. It shows the spinner while its own answer is on its way, and waits disabled
 * while the other's is, or while `blocked` (a select with no option chosen).
 */
function DialogAction(props: {
  readonly action: Action;
  readonly sending: Action | null;
  readonly blocked: boolean;
  readonly onPress: () => void;
  readonly label: string;
}): JSX.Element {
  const waiting = (): boolean => props.sending !== null && props.sending !== props.action;
  return (
    <Button
      size="sm"
      variant={props.action === "cancel" ? "secondary" : undefined}
      type="button"
      data-helm-dialog-action={props.action}
      loading={props.sending === props.action}
      disabled={waiting() || props.blocked}
      onClick={() => props.onPress()}
    >
      {props.label}
    </Button>
  );
}

type DialogOf<M extends PiExtensionDialogRequest["method"]> = Extract<
  PiExtensionDialogRequest,
  { readonly method: M }
>;

/** `request` when it is a dialog of `method`, else undefined (for a `Match`). */
function ofMethod<M extends PiExtensionDialogRequest["method"]>(
  request: PiExtensionDialogRequest,
  method: M,
): DialogOf<M> | undefined {
  return request.method === method ? (request as DialogOf<M>) : undefined;
}

/** The part of a card that differs by method: the message, the options, or the field. */
function DialogBody(props: {
  readonly request: PiExtensionDialogRequest;
  readonly value: string;
  readonly onValue: (value: string) => void;
  readonly locked: boolean;
  readonly onSubmit: () => void;
}): JSX.Element {
  return (
    <Switch>
      <Match when={ofMethod(props.request, "confirm")}>
        {(confirm) => (
          <FoldedMessage label="Message">
            <p class="m-0 whitespace-pre-wrap break-words">{confirm().message}</p>
          </FoldedMessage>
        )}
      </Match>
      <Match when={ofMethod(props.request, "select")}>
        {(select) => (
          <div class="flex flex-wrap gap-[7px]" role="group" aria-label="Options">
            <For each={select().options}>
              {(option) => {
                const chosen = (): boolean => props.value === option;
                return (
                  <Button
                    variant={chosen() ? "default" : "outline"}
                    size="sm"
                    type="button"
                    aria-pressed={chosen() ? "true" : "false"}
                    disabled={props.locked}
                    onClick={() => props.onValue(option)}
                  >
                    {option}
                  </Button>
                );
              }}
            </For>
          </div>
        )}
      </Match>
      <Match when={ofMethod(props.request, "input")}>
        {(input) => (
          <TextField value={props.value} onChange={props.onValue}>
            <TextFieldInput
              aria-label={input().title}
              placeholder={input().placeholder}
              class="h-8"
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.isComposing) return;
                event.preventDefault();
                props.onSubmit();
              }}
            />
          </TextField>
        )}
      </Match>
      <Match when={ofMethod(props.request, "editor")}>
        {(editor) => (
          <TextField value={props.value} onChange={props.onValue}>
            <TextFieldTextArea aria-label={editor().title} class="min-h-24" />
          </TextField>
        )}
      </Match>
    </Switch>
  );
}

/**
 * A long message folded to a fixed height (eleven rem, seven or eight lines of the card's text, so
 * a stack of dialogs still leaves the transcript in view), with a fade at its foot and a toggle
 * under it that unfolds the rest in place. The fade and the toggle show only while the folded box
 * clips its text; the box is checked again whenever the box or its text changes size, and after
 * each toggle.
 */
function FoldedMessage(props: { readonly label: string; readonly children: JSX.Element }) {
  const [unfolded, setUnfolded] = createSignal(false);
  const [clipped, setClipped] = createSignal(false);
  const boxId = `helm-dialog-message-${createUniqueId()}`;
  let box: HTMLElement | undefined;
  let text: HTMLDivElement | undefined;
  // Only a folded box can clip; an unfolded one grows to its text, so it keeps the last answer.
  const check = (): void => {
    if (box?.dataset.folded === undefined || text === undefined) return;
    // The text is cut when it runs past the box's inner edge (the bottom border is 1 px).
    const outer = box.getBoundingClientRect();
    setClipped(outer.height > 0 && text.getBoundingClientRect().bottom > outer.bottom - 1);
  };
  onSettled(() => {
    if (typeof ResizeObserver !== "function" || box === undefined || text === undefined) return;
    const sizes = new ResizeObserver(check);
    for (const target of [box, text]) sizes.observe(target);
    return () => sizes.disconnect();
  });
  const flip = (): void => {
    setUnfolded(!unfolded());
    // Folding back need not resize the box (the text may have come to fit while unfolded).
    setTimeout(check, 0);
  };
  const toggle = (
    <Button
      variant="link"
      size="xs"
      type="button"
      class="self-start"
      aria-controls={boxId}
      aria-expanded={unfolded() ? "true" : "false"}
      onClick={flip}
    >
      {unfolded() ? "Show less" : "Show all"}
    </Button>
  );
  return [
    <section
      ref={box}
      id={boxId}
      aria-label={props.label}
      data-folded={unfolded() ? undefined : ""}
      class="relative rounded-lg border border-border bg-background p-[11px] text-muted-foreground data-[folded]:max-h-44 data-[folded]:overflow-clip"
    >
      {/* The fade is positioned, so it paints over the text that follows it. */}
      <Show when={!unfolded() && clipped()}>
        <span
          aria-hidden="true"
          class="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-linear-to-b from-transparent to-background"
        />
      </Show>
      <div ref={text}>{props.children}</div>
    </section>,
    <Show when={unfolded() || clipped()}>{toggle}</Show>,
  ];
}

/** Pi's open extension dialogs, oldest first; the oldest takes the focus. */
export function ExtensionDialogs(props: {
  readonly requests: readonly PiExtensionDialogRequest[];
  readonly respond: Respond;
}): JSX.Element {
  return (
    <Show when={props.requests.length > 0}>
      <div data-helm-dialogs="" class="grid gap-2 border-b border-sidebar-border p-3">
        <For each={props.requests}>
          {(request, index) => (
            <DialogCard request={request} respond={props.respond} takesFocus={index() === 0} />
          )}
        </For>
      </div>
    </Show>
  );
}
