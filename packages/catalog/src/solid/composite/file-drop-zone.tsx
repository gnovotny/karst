import type { JSX } from "@solidjs/web";
import { createSignal, Show } from "solid-js";
import UploadIcon from "@lucide/solid/icons/upload";
import XIcon from "@lucide/solid/icons/x";

import { cn } from "../lib/utils";
import { IconButton } from "../ui/icon-button";
import { FileChip } from "./file-view";

type FileDropZoneProps = {
  /** The file input's accessible name. */
  readonly label: string;
  /** The file input's `accept` list; a dropped file must match it too. */
  readonly accept: string;
  /** A muted line under the prompt, such as the accepted types or a row cap. */
  readonly hint?: string;
  readonly disabled?: boolean;
  /** One chosen or dropped file that matches `accept`. */
  readonly onFile: (file: File) => void;
  /** A dropped file that does not match `accept`, or more than one file. */
  readonly onRefuse: (reason: string) => void;
};

/** Whether `file` matches an `accept` list: extensions (`.csv`), exact types and `type/*` groups. */
const fileAccepted = (file: File, accept: string): boolean => {
  const rules = accept
    .split(",")
    .map((rule) => rule.trim().toLowerCase())
    .filter(Boolean);
  if (rules.length === 0) return true;
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  return rules.some((rule) =>
    rule.startsWith(".")
      ? name.endsWith(rule)
      : rule.endsWith("/*")
        ? type.startsWith(rule.slice(0, -1))
        : type === rule,
  );
};

/** The short name of an accept rule's type, as a hint names it. */
const TYPE_NAMES: Readonly<Record<string, string>> = {
  "image/png": "PNG",
  "image/jpeg": "JPEG",
  "image/gif": "GIF",
  "image/webp": "WebP",
  "image/svg+xml": "SVG",
  "application/pdf": "PDF",
  "text/plain": "text",
  "text/csv": "CSV",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
};

/** An accept list in short names: "PNG, JPEG or GIF"; an extension reads upper-case ("CSV"). */
export const acceptText = (accept: string): string => {
  const names = [
    ...new Set(
      accept
        .split(",")
        .map((rule) => rule.trim().toLowerCase())
        .filter(Boolean)
        .map((rule) =>
          rule.startsWith(".") ? rule.slice(1).toUpperCase() : (TYPE_NAMES[rule] ?? rule),
        ),
    ),
  ];
  return names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
};

// A dashed, rounded region that tints while a file is dragged over it.
// The whole region is the file input's label, so a click or Enter opens the picker.
/** Internal: a dashed region that takes one file by click or drop, checked against `accept`. */
const FileDropZone = (props: FileDropZoneProps): JSX.Element => {
  const [dragging, setDragging] = createSignal(false);
  const take = (files: ArrayLike<File> | null | undefined): void => {
    if (props.disabled || files == null || files.length === 0) return;
    if (files.length > 1) return props.onRefuse("Choose one file.");
    const file = files[0]!;
    if (!fileAccepted(file, props.accept))
      return props.onRefuse(
        `${file.name} is not an accepted file type (${acceptText(props.accept)}).`,
      );
    props.onFile(file);
  };
  return (
    <label
      data-slot="file-drop-zone"
      data-dragging={dragging() ? "" : undefined}
      data-disabled={props.disabled ? "" : undefined}
      class={cn(
        "flex cursor-pointer flex-col items-center gap-1 rounded-lg border border-dashed border-input bg-card px-4 py-6 text-center text-sm text-muted-foreground transition-colors duration-120 ease-out",
        "hover:bg-accent focus-within:ring-1 focus-within:ring-ring data-[dragging]:border-ring data-[dragging]:bg-accent",
        "data-[disabled]:cursor-not-allowed data-[disabled]:opacity-42",
      )}
      onDragEnter={(event) => {
        event.preventDefault();
        if (!props.disabled) setDragging(true);
      }}
      onDragOver={(event) => event.preventDefault()}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        take(event.dataTransfer?.files);
      }}
    >
      <UploadIcon class="mb-1 size-5" />
      <span>
        <span class="font-medium text-foreground">Choose a file</span> or drop it here
      </span>
      <Show when={props.hint}>
        <span class="text-xs">{props.hint}</span>
      </Show>
      <input
        type="file"
        accept={props.accept}
        aria-label={props.label}
        class="sr-only"
        disabled={props.disabled}
        onChange={(event) => {
          const files = event.currentTarget.files;
          take(files === null ? undefined : [...files]);
          event.currentTarget.value = "";
        }}
      />
    </label>
  );
};

/** Internal: a chosen file as FileView's chip (type tile, name, size) with Remove. */
const ChosenFile = (props: {
  readonly file: File;
  readonly onRemove?: () => void;
}): JSX.Element => {
  return (
    <div
      data-slot="chosen-file"
      class="flex h-10 min-w-0 items-center gap-2 rounded-md border bg-card pl-1.5 pr-1 text-sm"
    >
      <FileChip file={props.file} tile="size-7" />
      <IconButton
        label={`Remove ${props.file.name}`}
        variant="ghost"
        size="icon-sm"
        class="ml-auto"
        disabled={props.onRemove === undefined}
        onClick={() => props.onRemove?.()}
      >
        <XIcon class="size-4" />
      </IconButton>
    </div>
  );
};

export { ChosenFile, FileDropZone, fileAccepted };
