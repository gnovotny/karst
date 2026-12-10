// Files' viewer (docs/specs/projection.md#structure-tab, R7): the open file as a read-only catalog
// `CodeBlock` filling its pane, titled by its path, with line numbers and the panel highlighter.
// The store reads it in ranges from line 1, so the gutter stays absolute; Load more shows while
// more lines follow. A file opened at a line (Open source, R8) marks it and scrolls it into view. A
// refusal (R18's floor one included) and an empty file are said in text; a failed read offers
// Retry. An asset shows its type and size, and an image itself, fitted to the pane. One component
// draws it in the side panel and below the Files tree.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import { Button, CodeBlock } from "@karst/catalog";
import { panelHighlighter, type PanelHighlighter } from "@karst/chat/markdown";
import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";

import { FILES_TOO_WIDE, type FileStore, type FileView } from "./file-store";
import { ListFailure, ListLoading, ListMessage } from "./list-status";

type ReadyView = Extract<FileView, { kind: "ready" }>;
type AssetView = Extract<FileView, { kind: "asset" }>;
type FailedView = Extract<FileView, { kind: "error" }>;

function ReadyFile(props: {
  readonly view: ReadyView;
  readonly files: FileStore;
  readonly highlighter: PanelHighlighter;
}): JSX.Element {
  const failed = (): string | undefined => {
    const more = props.view.more;
    return typeof more === "object" ? more.failed : undefined;
  };
  return (
    <Show
      when={props.view.text !== ""}
      fallback={<ListMessage title={props.view.path} description="This file has no lines." />}
    >
      <CodeBlock
        code={props.view.text.endsWith("\n") ? props.view.text.slice(0, -1) : props.view.text}
        path={props.view.path}
        title={props.view.path}
        lineNumbers
        markLine={props.files.state.line}
        fill
        highlighter={props.highlighter}
        class="min-h-0 flex-1"
      />
      <Show when={!props.view.endOfFile}>
        <div class="flex shrink-0 flex-wrap items-center gap-2 pt-2" data-files-more="">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={props.view.more === "loading"}
            onClick={() => void props.files.more()}
          >
            {props.view.more === "loading" ? "Loading…" : "Load more"}
          </Button>
          <span class="text-xs text-muted-foreground">
            Lines 1–{props.view.endLine.toLocaleString("en-US")} shown
          </span>
          <Show when={failed()}>
            {(message) => (
              <p role="alert" class="basis-full whitespace-pre-wrap text-xs text-destructive">
                {message()}
              </p>
            )}
          </Show>
        </div>
      </Show>
    </Show>
  );
}

/** A byte length as `512 B`, `12.3 kB` or `4.1 MB`. */
function assetSizeText(bytes: number): string {
  if (bytes < 1e3) return `${String(bytes)} B`;
  if (bytes < 1e6) return `${(bytes / 1e3).toFixed(1)} kB`;
  return `${(bytes / 1e6).toFixed(1)} MB`;
}

function AssetFile(props: { readonly view: AssetView }): JSX.Element {
  return (
    <div class="flex min-h-0 flex-1 flex-col gap-2" data-files-asset="">
      <div class="min-w-0 shrink-0">
        <p class="truncate text-sm font-medium" title={props.view.path}>
          {props.view.path}
        </p>
        <p class="text-xs text-muted-foreground">
          {props.view.mimeType} · {assetSizeText(props.view.byteLength)}
        </p>
      </div>
      <Show when={props.view.url}>
        {(url) => (
          <div class="flex min-h-0 flex-1 items-center justify-center overflow-auto rounded-md border border-border p-2">
            <img src={url()} alt={props.view.path} class="max-h-full max-w-full object-contain" />
          </div>
        )}
      </Show>
    </div>
  );
}

/**
 * The open file in its pane: the side panel's whole height, or the lower part of the Files tab
 * under a top border; nothing while no file is open.
 */
export function FileViewer(props: {
  readonly files: FileStore;
  readonly placement: "side" | "below";
  /** The shell's highlighter by default. */
  readonly highlighter?: PanelHighlighter;
}): JSX.Element {
  const highlighter = (): PanelHighlighter => props.highlighter ?? panelHighlighter;
  return (
    <Show when={props.files.view()}>
      {(view) => (
        <div
          class={
            props.placement === "side"
              ? "flex min-h-0 flex-1 flex-col p-3"
              : "flex h-[55%] min-h-0 shrink-0 flex-col border-t border-sidebar-border p-3"
          }
          data-files-viewer={view().path}
        >
          <Show when={view().kind === "loading"}>
            <ListLoading label={`Reading ${view().path}`} size="sm" />
          </Show>
          <Show when={view().kind === "error" ? (view() as FailedView) : undefined}>
            {(error) => (
              <ListFailure
                title={error().path}
                message={error().message}
                onRetry={error().message === FILES_TOO_WIDE ? undefined : () => props.files.retry()}
              />
            )}
          </Show>
          <Show when={view().kind === "asset" ? (view() as AssetView) : undefined}>
            {(asset) => <AssetFile view={asset()} />}
          </Show>
          <Show when={view().kind === "ready" ? (view() as ReadyView) : undefined}>
            {(ready) => (
              <ReadyFile view={ready()} files={props.files} highlighter={highlighter()} />
            )}
          </Show>
        </div>
      )}
    </Show>
  );
}
