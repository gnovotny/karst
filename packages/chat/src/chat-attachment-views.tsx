// Attachments as the chat shows them: the composer's above its input (thumbnails and file chips,
// each with a remove button), a sent message's file chips, and a sent image read through the
// conversation's route (`attachment-images.ts`).
//
// The thumbnail with its enlarged remove target is ported from EmDash Build
// (`src/client/components/Composer.tsx`, the attached photos list; MIT, Copyright 2026 Cloudflare,
// Inc.; license text in packages/helm/src/panel/emdash-upstream/LICENSE), with Karst's tokens and a
// file chip beside it.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import { Button } from "@karst/catalog";
import type { JSX } from "@solidjs/web";
import { createContext, createEffect, createSignal, For, onCleanup, Show } from "solid-js";

import { X } from "@karst/catalog/icons";
import type { ListedFileV1 } from "./attachments-block";
import { createImageReader, type ImageReader } from "./attachment-images";
import { imageBlob, type PreparedAttachment } from "./chat-attachments";
import type { ChatController, ChatLog } from "./chat-controller";
import { byteSize } from "./tool-card";

/** An object URL for `blob`, revoked when the calling owner is disposed; none without `URL.createObjectURL` (jsdom). */
function ownedObjectUrl(blob: Blob): string | undefined {
  if (typeof URL.createObjectURL !== "function") return undefined;
  const url = URL.createObjectURL(blob);
  onCleanup(() => URL.revokeObjectURL(url));
  return url;
}

function RemoveIcon(): JSX.Element {
  return <X class="size-2.5" />;
}

/** The name an attachment shows: an image's source file, a file's own. */
export const attachmentName = (item: PreparedAttachment): string =>
  item.kind === "image" ? item.name : item.file.name;

/** The draft's attachments above the input, in order, each removable. */
export function ComposerAttachments(props: {
  readonly attachments: readonly PreparedAttachment[];
  readonly onRemove: (item: PreparedAttachment) => void;
}): JSX.Element {
  return (
    <ul
      aria-label="Attachments"
      data-conversation-attachments=""
      class="flex flex-wrap gap-2 px-1 pt-1 pb-1.5"
    >
      <For each={props.attachments}>
        {(item) => (
          <li class="relative" data-conversation-attachment={item.kind}>
            {item.kind === "image" ? (
              <img
                src={ownedObjectUrl(imageBlob(item.image))}
                alt={item.name}
                title={`${item.name} (${String(item.width)}x${String(item.height)})`}
                class="size-14 rounded-xl border border-border object-cover"
              />
            ) : (
              <div
                title={item.file.name}
                class="flex h-14 max-w-40 flex-col justify-center rounded-xl border border-border bg-muted px-3 text-xs"
              >
                <span class="truncate font-medium">{item.file.name}</span>
                <span class="text-muted-foreground">{byteSize(item.size)}</span>
              </div>
            )}
            <Button
              variant="unstyled"
              data-conversation-action="remove-attachment"
              aria-label={`Remove ${attachmentName(item)}`}
              title="Remove"
              onClick={() => props.onRemove(item)}
              class="absolute -end-1.5 -top-1.5 flex size-5 items-center justify-center rounded-full bg-foreground text-background shadow-sm transition-transform duration-150 before:absolute before:-inset-1.5 before:content-[''] hover:scale-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              <RemoveIcon />
            </Button>
          </li>
        )}
      </For>
    </ul>
  );
}

/** A sent message's files, as its attachments block lists them: name and size. */
export function SentFiles(props: { readonly files: readonly ListedFileV1[] }): JSX.Element {
  return (
    <ul aria-label="Attached files" class="mt-1.5 flex flex-wrap gap-1.5">
      <For each={props.files}>
        {(file) => (
          <li
            data-helm-attachment="file"
            title={file.name}
            class="flex max-w-56 items-center gap-1.5 rounded-lg border border-border bg-muted px-2 py-1 text-xs"
          >
            <span class="truncate font-medium">{file.name}</span>
            <span class="shrink-0 text-muted-foreground">{byteSize(file.bytes)}</span>
          </li>
        )}
      </For>
    </ul>
  );
}

/** A log's image reader and its open message. */
export interface SentImages {
  readonly reader: ImageReader;
  readonly openMessageKey: () => string | null;
}

/** The images of a full transcript's log; none: placeholders. */
export const SentImagesContext = createContext<SentImages | null>(null);

/**
 * A log's images as `SentImagesContext` holds them, read through the conversation's route (`read`,
 * `ChatController.attachment`), one log's reads in one reader. The reader ends with the owner this
 * is called under.
 */
export function createSentImages(
  log: ChatLog,
  read: NonNullable<ChatController["attachment"]>,
): SentImages {
  const reader = createImageReader((target, signal) => read(log.conversationId, target, signal));
  onCleanup(() => reader.dispose());
  return { reader, openMessageKey: () => log.state().openMessageKey };
}

/**
 * A user message's image block: read once the message is no longer open, shown from a blob URL;
 * the placeholder until then, and when the read fails.
 */
export function SentImage(props: {
  readonly images: SentImages;
  readonly messageKey: string;
  readonly timestamp: number;
  readonly index: number;
  readonly mimeType: string;
}): JSX.Element {
  const [blob, setBlob] = createSignal<Blob | null>(null, { ownedWrite: true });
  createEffect(
    () => props.images.openMessageKey() === props.messageKey,
    (open) => {
      if (open) return;
      const left = new AbortController();
      void props.images.reader.image(props.timestamp, props.index, left.signal).then((read) => {
        if (!left.signal.aborted && read !== null) setBlob(read);
      });
      return () => {
        left.abort();
      };
    },
  );
  return (
    <Show
      when={blob()}
      keyed
      fallback={
        <p data-helm-part="image" class="text-xs text-muted-foreground">
          [image {props.mimeType}]
        </p>
      }
    >
      {(read: Blob) => (
        <Show when={ownedObjectUrl(read)}>
          {(url) => (
            <img
              data-helm-part="image"
              src={url()}
              alt="Attached image"
              class="my-1 max-h-64 max-w-full rounded-lg border border-border object-contain"
            />
          )}
        </Show>
      )}
    </Show>
  );
}
