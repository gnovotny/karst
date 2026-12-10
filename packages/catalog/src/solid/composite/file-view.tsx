import { Dynamic, type JSX } from "@solidjs/web";
import { Show } from "solid-js";
import DownloadIcon from "@lucide/solid/icons/download";
import FileArchiveIcon from "@lucide/solid/icons/file-archive";
import FileIcon from "@lucide/solid/icons/file";
import FileSpreadsheetIcon from "@lucide/solid/icons/file-spreadsheet";
import FileTextIcon from "@lucide/solid/icons/file-text";

import { cn } from "../lib/utils";
import { storageUrl } from "../storage-runtime.js";
import { createStoredBlob } from "../stored-blob";
import { Badge } from "../ui/badge";
import { Skeleton } from "../ui/skeleton";

type FileViewProps = {
  /** Whole blob value from a blob field. */
  readonly value: unknown;
  readonly alt?: string;
  /** Sizes an image thumbnail only; other states keep their own size. */
  readonly class?: string;
};

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

/**
 * A byte count in 1024-based units, "512 B", "12 KB", "1.2 MB": the largest unit the count
 * reaches, up to TB. Bytes and kilobytes are whole numbers; megabytes and up keep one decimal.
 */
function fileSizeText(bytes: number): string {
  let unit = 0;
  let amount = bytes;
  while (unit < BYTE_UNITS.length - 1 && amount >= 1024) {
    amount /= 1024;
    unit += 1;
  }
  const number = unit < 2 ? String(Math.round(amount)) : amount.toFixed(1);
  return `${number} ${BYTE_UNITS[unit]}`;
}

const typeIcon = (contentType: string): ((props: { class?: string }) => JSX.Element) => {
  if (/csv|spreadsheet|excel/u.test(contentType)) return FileSpreadsheetIcon;
  if (/zip|compressed|tar|archive/u.test(contentType)) return FileArchiveIcon;
  if (contentType.startsWith("text/") || /pdf|document|word|rtf/u.test(contentType))
    return FileTextIcon;
  return FileIcon;
};

/** Internal: a file chip's type tile, name and size, also a chosen file's. */
const FileChip = (props: { readonly file: Pick<File, "type" | "name" | "size">; tile: string }) => (
  <>
    <span class={cn("grid shrink-0 place-items-center rounded-sm bg-secondary", props.tile)}>
      <Dynamic component={typeIcon(props.file.type)} class="size-3.5 text-muted-foreground" />
    </span>
    <span class="min-w-0 truncate">{props.file.name}</span>
    <span class="sr-only">, </span>
    <span class="shrink-0 text-xs tabular-nums text-muted-foreground">
      {fileSizeText(props.file.size)}
    </span>
  </>
);

// A file chip: a type tile, the name, the size as "1.2 MB", and a failed file as
// a danger badge. One link downloads, so the chip stays one hit target inside a table cell. The
// loading line waits LoadingState's 360 ms grace, so a fast metadata read shows nothing.
/** An attached file, resolved through the storage membrane; images show as a thumbnail linked to the file and other files download. */
const FileView = (props: FileViewProps): JSX.Element => {
  const file = createStoredBlob(() => props.value);
  return (
    <Show when={file()} keyed>
      {(state) => {
        if (state.status === "pending")
          return (
            // The grace fade sits on a wrapper: on the Skeleton itself its pulse, the more
            // specific rule, would replace it.
            <span class={"inline-flex max-w-full animate-loading-in"}>
              <Skeleton
                aria-busy="true"
                aria-label="Loading file"
                // Kobalte's Skeleton sets its size inline (100% by auto unless given), over classes.
                width={192}
                height={32}
                class="max-w-full rounded-md"
              />
            </span>
          );
        if (state.status === "failed")
          return <Badge variant="error">File unavailable ({state.code})</Badge>;
        if (state.status !== "ready") return undefined;
        if (state.metadata.contentType.startsWith("image/")) {
          const label = props.alt ?? state.blob.name ?? "File";
          return (
            <a
              href={storageUrl(state.blob)}
              target="_blank"
              rel="noopener"
              aria-label={`Open ${label}`}
              class="inline-flex shrink-0 rounded focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <img
                src={storageUrl(state.blob)}
                alt={label}
                class={cn("size-10 rounded object-cover", props.class)}
              />
            </a>
          );
        }
        return (
          <a
            href={storageUrl(state.blob)}
            download={state.blob.name ?? ""}
            class="inline-flex h-8 max-w-full items-center gap-2 rounded-md border bg-card pl-1 pr-2 text-sm transition-colors duration-120 ease-out hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <FileChip
              file={{
                type: state.metadata.contentType,
                name: state.blob.name ?? "Download file",
                size: state.metadata.sizeBytes,
              }}
              tile="size-6"
            />
            <DownloadIcon class="size-3.5 shrink-0 text-muted-foreground" />
          </a>
        );
      }}
    </Show>
  );
};

export { FileChip, FileView };
export type { FileViewProps };
