// Karst-specific presentation of Pi tool calls. Outcomes are read from public
// MCP result details, never inferred from a successful tool transport or prose.
//
// `ToolBody` is a tool row's expanded body (`activity-list.tsx` draws the row, its sentence and
// its "Technical details"); `ToolLine` is the compact transcript's one line per call.
import type { JSX } from "@solidjs/web";
import { For, Show, useContext } from "solid-js";
import {
  Button,
  CodeBlock,
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@karst/catalog";
import { NOTICE_DIAGNOSTIC_CODES } from "@karst/authoring-surface/diagnostic-notices";
import type {
  SourceTargetModuleChangeV1,
  SourceTargetResultV1,
} from "@karst/authoring-surface/source-target-contract";
import { ChevronRight } from "@karst/catalog/icons";
import {
  bashCardView,
  type BashCardView,
  type BashOutputView,
  type BashRunView,
} from "./bash-card";
import {
  confirmationReasonsOf,
  diagnosticsOf,
  dryRunOf,
  type DryRunView,
  mcpObjectOf,
  mcpResultOf,
  explanationOf,
  type DiagnosticExplanationView,
  guidanceTextOf,
  loadedToolsOf,
  type LoadedToolsView,
  observationOf,
  type ObservationView,
  questionReplyOf,
  record,
  detailsOf,
  string,
  targetResultOf,
} from "./tool-result";
import type { HelmToolCall, HelmNestedToolCall } from "./state";
import { classifierPercent } from "./classifier-trace";
import { QuestionCard, QuestionResolution } from "./questions";
import { Markdown, usePanelHighlighter } from "./markdown";
import { programSaveOf, ProgramLinksContext } from "./program-links";
import { MisfitConfirm } from "./misfit-form";
import { pendingMisfitConfirmation } from "./operation-confirmation";
import { RowDeleteConfirm } from "./row-delete-confirm";
import { rowHoldOf } from "./row-hold-view";

/**
 * The lines a code block in the activity panel shows before its "Show all"; the panel is the only
 * scroller, so no block caps its height or scrolls itself.
 */
export const PANEL_CODE_LINES = 15;

function targetOutcomeOf(part: HelmToolCall): SourceTargetResultV1 | null {
  return targetResultOf(mcpResultOf(part));
}

/**
 * A save's body: what needs the person or went wrong, then the change. The applied module diffs
 * show when the result has them, else the requested change. The status and draft state are in the
 * row's sentence and Technical details; only what needs attention is said here.
 */
function TargetMutation(props: {
  readonly part: HelmToolCall;
  readonly result: SourceTargetResultV1;
  readonly consent: boolean;
}): JSX.Element {
  const result = () => props.result;
  const modules = () => moduleChangesOf(result().modules);
  return (
    <div data-helm-source-outcome={result().status} class="mt-2 space-y-2 text-xs">
      <Show when={result().status === "uncertain"}>
        <p class="text-warning-foreground">Save outcome unknown.</p>
      </Show>
      <Show
        when={result().draft.invalidated}
        fallback={
          <Show when={result().draft.dirty}>
            <p class="text-muted-foreground">The draft has unsaved changes.</p>
          </Show>
        }
      >
        <p class="text-warning-foreground">Saved source changed; merge or discard pending work.</p>
      </Show>
      <Show when={result().confirmation}>
        {(confirmation) => (
          <p class="text-muted-foreground">
            Needs confirmation: {confirmationReasonsOf(confirmation()).join(", ")}
          </p>
        )}
      </Show>
      <Show when={props.consent && pendingMisfitConfirmation(result())}>
        {(pending) => <MisfitConfirm pending={pending()} />}
      </Show>
      <Show when={modules().length === 0}>
        <Show when={result().status === "saved"}>
          <p class="text-muted-foreground">Saved diff unavailable; showing the requested change.</p>
        </Show>
        <RequestedChange request={props.part.args} />
      </Show>
      <FileChanges files={modules().map(moduleFile)} />
      <Diagnostics result={result()} />
    </div>
  );
}

/** A module an NF operation batch wrote: its `@@` diff, or its text when it had none to diff. */
interface ModuleChangeView {
  readonly path: string;
  readonly change: Exclude<SourceTargetModuleChangeV1["change"], "removed">;
  readonly diff?: string;
  readonly text?: string;
}

/** `SourceTargetResultV1.modules`, read field by field; an entry that does not decode is skipped. */
function moduleChangesOf(value: unknown): readonly ModuleChangeView[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown): ModuleChangeView[] => {
    const row = record(item);
    const path = string(row?.path);
    const change = row?.change;
    if (
      path === undefined ||
      (change !== "spliced" &&
        change !== "reprinted" &&
        change !== "created" &&
        change !== "replaced")
    )
      return [];
    const diff = string(row?.diff);
    const text = string(row?.text);
    if (diff !== undefined) return [{ path, change, diff }];
    if (text !== undefined) return [{ path, change, text }];
    return [];
  });
}

const MODULE_CHANGE_LABELS: Readonly<Record<ModuleChangeView["change"], string>> = {
  spliced: "Changed",
  reprinted: "Reprinted",
  created: "Created",
  replaced: "Replaced",
};

function ModuleChange(props: {
  readonly module: ModuleChangeView;
  readonly titled: boolean;
}): JSX.Element {
  const highlighter = usePanelHighlighter();
  const module = () => props.module;
  return (
    <div data-helm-module-change={module().path} class="mt-2">
      <CodeBlock
        code={module().diff ?? module().text ?? ""}
        diff={module().diff !== undefined}
        compact
        wrap
        previewLines={PANEL_CODE_LINES}
        path={module().path}
        title={props.titled ? module().path : undefined}
        label={MODULE_CHANGE_LABELS[module().change]}
        highlighter={highlighter}
      />
    </div>
  );
}

/** A changed file: its path, what happened to it, and its saved module or requested rows. */
interface FileChangeEntry {
  readonly path: string;
  /** What happened and how much, such as "Edited · +3 −2". */
  readonly summary: string;
  readonly module?: ModuleChangeView;
  readonly rows?: readonly RequestedReplacementRow[];
}

/** Lines in `text`; a trailing newline adds none. */
function lineCount(text: string): number {
  return text === "" ? 0 : text.replace(/\n$/u, "").split("\n").length;
}

/** A patch's added and removed lines as "+a −r". */
function patchCounts(patch: string): string {
  let added = 0;
  let removed = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("+")) added += 1;
    else if (line.startsWith("-")) removed += 1;
  }
  return `+${added} −${removed}`;
}

function moduleFile(module: ModuleChangeView): FileChangeEntry {
  const label = MODULE_CHANGE_LABELS[module.change];
  return {
    path: module.path,
    summary:
      module.diff === undefined
        ? `${label} · ${lineTotal(lineCount(module.text ?? ""))}`
        : `${label} · ${patchCounts(module.diff)}`,
    module,
  };
}

/** A path's requested rows as one file: a write, a delete, or its replacements together. */
function requestedFiles(rows: readonly RequestedReplacementRow[]): FileChangeEntry[] {
  const byPath = new Map<string, RequestedReplacementRow[]>();
  for (const row of rows) {
    const same = byPath.get(row.path);
    if (same === undefined) byPath.set(row.path, [row]);
    else same.push(row);
  }
  return [...byPath].map(([path, same]) => {
    const kind = same[0]!.kind;
    let summary = "Deleted";
    if (kind === "write") summary = `Written · ${lineTotal(lineCount(same[0]!.next ?? ""))}`;
    else if (kind !== "delete") {
      const added = same.reduce((total, row) => total + lineCount(row.next ?? ""), 0);
      const removed = same.reduce((total, row) => total + lineCount(row.old ?? ""), 0);
      summary = `Edited · +${added} −${removed}`;
    }
    return { path, summary, rows: same };
  });
}

/**
 * A change's files. One file shows its blocks; several are a list of closed rows, each naming its
 * path and what happened to it, that open to the file's blocks. The panel stays short until a
 * person picks what to read.
 */
function FileChanges(props: { readonly files: readonly FileChangeEntry[] }): JSX.Element {
  return (
    <Show
      when={props.files.length > 1}
      fallback={
        <For each={props.files} keyed={(file) => file.path}>
          {(file) => <FileBody file={file()} titled />}
        </For>
      }
    >
      <FileList>
        <For each={props.files} keyed={(file) => file.path}>
          {(file) => (
            <FileItem path={file().path} summary={file().summary}>
              <FileBody file={file()} titled={false} />
            </FileItem>
          )}
        </For>
      </FileList>
    </Show>
  );
}

function FileList(props: { readonly children: JSX.Element }): JSX.Element {
  return (
    <ul
      data-helm-file-list=""
      class="mt-2 divide-y divide-border rounded-md border border-border bg-background"
    >
      {props.children}
    </ul>
  );
}

/**
 * A file's blocks: its saved module, else its requested rows. `titled` is false inside a file
 * list, whose row already names the path. A rebuilt entry with the same content keeps its blocks.
 */
function FileBody(props: {
  readonly file: FileChangeEntry;
  readonly titled: boolean;
}): JSX.Element {
  return (
    <Show
      when={props.file.module}
      fallback={
        <For each={props.file.rows ?? []} keyed={false}>
          {(row) => <RequestedReplacement row={row()} titled={props.titled} />}
        </For>
      }
    >
      {(module) => <ModuleChange module={module()} titled={props.titled} />}
    </Show>
  );
}

/** One row of a file list: a toggle naming the path and its summary, then the file's blocks. */
function FileItem(props: {
  readonly path: string;
  readonly summary: string;
  readonly children: JSX.Element;
}): JSX.Element {
  return (
    <Collapsible as="li" data-helm-file={props.path} class="min-w-0">
      <CollapsibleTrigger class="group/file flex w-full min-w-0 items-center gap-2 px-2.5 py-1.5 text-left hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
        <ChevronRight class="shrink-0 text-muted-foreground transition-transform duration-150 group-aria-expanded/file:rotate-90 motion-reduce:transition-none" />
        <span
          class="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground"
          title={props.path}
        >
          {props.path}
        </span>
        <span data-helm-file-summary="" class="shrink-0 tabular-nums text-muted-foreground">
          {props.summary}
        </span>
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <div class="px-2.5 pb-2.5">{props.children}</div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

/** What a source tool asked to change: a patch, or replacements, writes and deletes by path. */
function RequestedChange(props: { readonly request: unknown }): JSX.Element {
  return (
    <>
      <Show when={requestedPatch(props.request)}>{(patch) => <RequestDiff patch={patch()} />}</Show>
      <FileChanges files={requestedFiles(requestedReplacement(props.request))} />
    </>
  );
}

/** Paths as mono chips that wrap. */
function PathChips(props: { readonly paths: readonly string[] }): JSX.Element {
  return (
    <span class="flex min-w-0 flex-wrap gap-1">
      <For each={props.paths}>
        {(path) => (
          <span class="min-w-0 break-all rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
            {path}
          </span>
        )}
      </For>
    </span>
  );
}

/** A `dryRun` result: it says so, since the transport reports such a call as completed. */
function DryRunOutcome(props: {
  readonly view: DryRunView;
  readonly children?: JSX.Element;
}): JSX.Element {
  const view = () => props.view;
  return (
    <div
      data-helm-dry-run={view().outcome}
      class="mt-2 space-y-1.5 rounded-md border border-dashed border-border px-2.5 py-2 text-xs"
    >
      <p class="font-medium text-foreground">Dry run: nothing changed</p>
      <Show when={view().outcome === "unchanged"}>
        <p class="text-muted-foreground">This call would change no source.</p>
      </Show>
      <Show when={view().outcome === "refused"}>
        <p class="text-destructive">The proposal was refused.</p>
      </Show>
      <Show when={view().outcome === "ran"}>
        <p class="text-destructive">The script failed, so its writes were not assessed.</p>
      </Show>
      <Show when={view().changed.length > 0}>
        <div class="flex min-w-0 flex-wrap items-baseline gap-1.5 text-muted-foreground">
          Would change
          <PathChips paths={view().changed} />
        </div>
      </Show>
      <Show when={view().operations}>
        {(count) => (
          <p class="text-muted-foreground">
            Would change {count().changed} of {count().total} operations
          </p>
        )}
      </Show>
      <Show when={view().assessment}>
        {(decision) => <p class="text-muted-foreground">Assessment: {decision()}</p>}
      </Show>
      <Show when={view().confirmationReasons.length > 0}>
        <p class="text-muted-foreground">
          A save would need confirmation: {view().confirmationReasons.join(", ")}
        </p>
      </Show>
      {props.children}
    </div>
  );
}

/** Repair parameters on one line, or nothing when there are none. */
function repairParams(params: unknown): string | null {
  const row = record(params);
  if (row === null || Object.keys(row).length === 0) return null;
  try {
    return JSON.stringify(row);
  } catch {
    return null;
  }
}

/** Past this many characters a message folds where `Diagnostics` may fold it. */
const LONG_DIAGNOSTIC_CHARS = 240;

type DiagnosticItem = ReturnType<typeof diagnosticsOf>[number];

const diagnosticMessage = (item: DiagnosticItem): string =>
  item.message.startsWith(`${item.code}:`)
    ? item.message.slice(item.code.length + 1).trimStart()
    : item.message;

/**
 * Coded diagnostics as callouts: the code as a chip, the message, where it points, and the repair
 * the result names; a notice, which refuses nothing, is not in the error colour. `foldLong` makes a long one a closed row of its code and first words: a read
 * that worked can carry pages of advice for the agent.
 */
export function Diagnostics(props: {
  readonly result: unknown;
  readonly foldLong?: boolean;
}): JSX.Element {
  const items = () => diagnosticsOf(props.result);
  const omitted = () => record(record(props.result)?.diagnostics)?.omittedCount;
  return (
    <>
      <For each={items()}>
        {(item) => (
          <div
            data-helm-diagnostic={item.code}
            data-helm-notice={NOTICE_DIAGNOSTIC_CODES.has(item.code) ? "" : undefined}
            class={
              NOTICE_DIAGNOSTIC_CODES.has(item.code)
                ? "mt-2 rounded-md border border-border bg-background px-2.5 py-2 text-xs"
                : "mt-2 rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-2 text-xs"
            }
          >
            <Show
              when={props.foldLong === true && item.message.length > LONG_DIAGNOSTIC_CHARS}
              fallback={
                <>
                  {/* The code on its own line: beside the message, a long code narrowed it to a column. */}
                  <DiagnosticCode code={item.code} />
                  <DiagnosticBody item={item} />
                </>
              }
            >
              <Collapsible>
                <CollapsibleTrigger class="group/file flex w-full min-w-0 items-start gap-2 text-left focus-visible:outline-2 focus-visible:outline-ring">
                  <ChevronRight class="mt-0.5 shrink-0 text-muted-foreground transition-transform duration-150 group-aria-expanded/file:rotate-90 motion-reduce:transition-none" />
                  <span class="min-w-0 flex-1">
                    <DiagnosticCode code={item.code} />
                    <span class="mt-1 block truncate text-muted-foreground group-aria-expanded/file:hidden">
                      {diagnosticMessage(item).slice(0, LONG_DIAGNOSTIC_CHARS)}
                    </span>
                  </span>
                </CollapsibleTrigger>
                <CollapsiblePanel>
                  <DiagnosticBody item={item} />
                </CollapsiblePanel>
              </Collapsible>
            </Show>
          </div>
        )}
      </For>
      <Show when={typeof omitted() === "number" && (omitted() as number) > 0}>
        <p class="mt-1 text-xs text-muted-foreground">{String(omitted())} diagnostics omitted</p>
      </Show>
    </>
  );
}

function DiagnosticCode(props: { readonly code: string }): JSX.Element {
  return (
    <span
      class={
        NOTICE_DIAGNOSTIC_CODES.has(props.code)
          ? "inline-block max-w-full break-all rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground"
          : "inline-block max-w-full break-all rounded bg-destructive/10 px-1.5 py-0.5 font-mono text-[11px] text-destructive"
      }
    >
      {props.code}
    </span>
  );
}

function DiagnosticBody(props: { readonly item: DiagnosticItem }): JSX.Element {
  return (
    <>
      <p class="mt-1 min-w-0 break-words text-foreground">{diagnosticMessage(props.item)}</p>
      <Show when={props.item.file}>
        {(file) => (
          <p class="mt-1 break-all font-mono text-[11px] text-muted-foreground">
            {file()}
            {props.item.line === undefined ? "" : `:${props.item.line}`}
            {props.item.line === undefined || props.item.col === undefined
              ? ""
              : `:${props.item.col}`}
          </p>
        )}
      </Show>
      <Show when={props.item.repair}>
        {(repair) => (
          <p class="mt-1 flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-muted-foreground">
            Repair
            <span class="font-mono text-[11px] text-foreground">{repair().id}</span>
            <Show when={repairParams(repair().params)}>
              {(params) => <code class="break-all font-mono text-[11px]">{params()}</code>}
            </Show>
          </p>
        )}
      </Show>
    </>
  );
}

function requestedPatch(request: unknown): string | undefined {
  return string(record(request)?.patch);
}

const PATCH_FILE = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/mu;

/** A requested patch; the first file it names picks the highlighting. */
function RequestDiff(props: { readonly patch: string }): JSX.Element {
  const highlighter = usePanelHighlighter();
  return (
    <div data-helm-request-diff="" class="mt-2">
      <CodeBlock
        code={props.patch}
        diff
        compact
        wrap
        previewLines={PANEL_CODE_LINES}
        path={PATCH_FILE.exec(props.patch)?.[1]?.trim()}
        label="Requested patch"
        highlighter={highlighter}
      />
    </div>
  );
}

/** `ToolCard.tsx:683-696`: a replacement as Before and After, a write as its file content. */
function RequestedReplacement(props: {
  readonly row: RequestedReplacementRow;
  readonly titled: boolean;
}): JSX.Element {
  const row = () => props.row;
  const highlighter = usePanelHighlighter();
  return (
    <div data-helm-request-replacement={row().path} class="mt-2 space-y-2">
      <Show when={row().kind === "delete"}>
        <p class="break-all text-muted-foreground">
          Delete <span class="font-mono text-foreground">{row().path}</span>
        </p>
      </Show>
      <Show when={row().old}>
        {(old) => (
          <CodeBlock
            code={old()}
            mark="remove"
            compact
            wrap
            previewLines={PANEL_CODE_LINES}
            path={row().path}
            title={props.titled ? row().path : undefined}
            label="Before"
            highlighter={highlighter}
          />
        )}
      </Show>
      <Show when={row().next}>
        {(next) => (
          <CodeBlock
            code={next()}
            mark={row().kind === "write" ? undefined : "add"}
            compact
            wrap
            previewLines={PANEL_CODE_LINES}
            path={row().path}
            title={props.titled ? row().path : undefined}
            label={row().kind === "write" ? "File content" : "After"}
            highlighter={highlighter}
          />
        )}
      </Show>
    </div>
  );
}

interface RequestedReplacementRow {
  readonly path: string;
  readonly kind: string;
  readonly old?: string;
  readonly next?: string;
}

function requestedReplacement(request: unknown): readonly RequestedReplacementRow[] {
  const files = record(request)?.files;
  if (!Array.isArray(files)) return [];
  return files.flatMap((value) => {
    const file = record(value);
    const path = string(file?.path);
    const kind = string(file?.kind);
    if (path === undefined || kind === undefined) return [];
    if (kind === "write") return [{ path, kind, next: string(file?.source) }];
    if (kind === "delete") return [{ path, kind }];
    const replacements = file?.replacements;
    if (kind !== "replace" || !Array.isArray(replacements)) return [];
    return replacements.flatMap((pair) => {
      const row = record(pair);
      const old = string(row?.oldText);
      const next = string(row?.newText);
      return old === undefined || next === undefined ? [] : [{ path, kind, old, next }];
    });
  });
}

function lineTotal(count: number): string {
  return `${count} line${count === 1 ? "" : "s"}`;
}

/** `812 B`, `4.2 KB`, `13 KB`, `1.5 MB`. */
export function byteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  return kb < 1024 ? `${kb.toFixed(kb < 10 ? 1 : 0)} KB` : `${(kb / 1024).toFixed(1)} MB`;
}

/** A read range's span: "lines 4-9 of 48", "all 48 lines", or "no lines of 48". */
function rangeLabel(range: ObservationView["ranges"][number]): string {
  if (range.lineCount === 0) return `no lines of ${range.totalLines}`;
  if (range.startLine === 1 && range.lineCount === range.totalLines)
    return range.totalLines === 1 ? "1 line" : `all ${range.totalLines} lines`;
  const last = range.startLine + range.lineCount - 1;
  return range.startLine === last
    ? `line ${range.startLine} of ${range.totalLines}`
    : `lines ${range.startLine}-${last} of ${range.totalLines}`;
}

/** The characters one read range shows; past it the block says it was cut. */
const RANGE_MAX_CHARS = 20_000;

type ReadRange = ObservationView["ranges"][number];

/** One file shows its ranges; several are a list of closed rows, as a change's files are. */
function ReadFiles(props: { readonly ranges: readonly ReadRange[] }): JSX.Element {
  const files = () => {
    const byPath = new Map<string, ReadRange[]>();
    for (const range of props.ranges) {
      const same = byPath.get(range.path);
      if (same === undefined) byPath.set(range.path, [range]);
      else same.push(range);
    }
    return [...byPath].map(([path, ranges]) => ({ path, ranges }));
  };
  return (
    <Show when={files().length > 1} fallback={<ReadRanges ranges={props.ranges} titled />}>
      <FileList>
        <For each={files()} keyed={(file) => file.path}>
          {(file) => (
            <FileItem
              path={file().path}
              summary={
                file().ranges.length === 1
                  ? rangeLabel(file().ranges[0]!)
                  : `${file().ranges.length} parts`
              }
            >
              <ReadRanges ranges={file().ranges} titled={false} />
            </FileItem>
          )}
        </For>
      </FileList>
    </Show>
  );
}

/** Each range as a highlighted `CodeBlock`, titled by its path unless a file row names it. */
function ReadRanges(props: {
  readonly ranges: readonly ReadRange[];
  readonly titled: boolean;
}): JSX.Element {
  const highlighter = usePanelHighlighter();
  return (
    <div class="space-y-2">
      <For each={props.ranges} keyed={false}>
        {(range) => (
          <div data-helm-observed-range={range().path}>
            <Show
              when={range().lineCount > 0}
              fallback={
                <p class="font-mono text-[11px] text-muted-foreground">
                  {range().path}: {rangeLabel(range())}
                </p>
              }
            >
              <CodeBlock
                code={range().text.endsWith("\n") ? range().text.slice(0, -1) : range().text}
                compact
                wrap
                previewLines={PANEL_CODE_LINES}
                maxChars={RANGE_MAX_CHARS}
                path={range().path}
                title={props.titled ? range().path : undefined}
                label={rangeLabel(range())}
                highlighter={highlighter}
              />
            </Show>
            <Show when={range().continues}>
              <p class="mt-1 text-muted-foreground">
                More lines follow from line {range().startLine + range().lineCount}.
              </p>
            </Show>
          </div>
        )}
      </For>
    </div>
  );
}

/**
 * A source observation: the files read as a change's files are (`ReadFiles`), a listing
 * as paths with their size, search matches as path, line and preview. Hashes, bytes per range and
 * the basis stay in the row's Technical details; a note says only where the source came from when
 * that is not a clean draft of the project.
 */
function ObservationCard(props: { readonly view: ObservationView }): JSX.Element {
  const view = () => props.view;
  return (
    <div data-helm-observation={view().outcome} class="mt-2 space-y-2 text-xs">
      <Show when={view().outcome === "refused"}>
        <p class="text-destructive">Refused: no source returned</p>
      </Show>
      <Show when={view().note}>{(note) => <p class="text-muted-foreground">{note()}</p>}</Show>
      <Show when={view().invalidated}>
        <p class="text-warning-foreground">Saved source changed; merge or discard pending work.</p>
      </Show>
      <Show when={view().files.length > 0}>
        <ul class="divide-y divide-border overflow-hidden rounded-md border border-border bg-background">
          <For each={view().files}>
            {(file) => (
              <li class="flex min-w-0 items-baseline gap-2 px-2.5 py-1.5">
                <span
                  class="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground"
                  title={file.path}
                >
                  {file.path}
                </span>
                <span class="shrink-0 tabular-nums text-muted-foreground">
                  {lineTotal(file.lineCount)} · {byteSize(file.utf8Bytes)}
                </span>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={view().outcome === "listed" && view().files.length === 0}>
        <p class="text-muted-foreground">No files.</p>
      </Show>
      <ReadFiles ranges={view().ranges} />
      <Show when={view().matches.length > 0}>
        <ul class="divide-y divide-border overflow-hidden rounded-md border border-border bg-background">
          <For each={view().matches}>
            {(match) => (
              <li class="min-w-0 px-2.5 py-1.5">
                <p class="truncate font-mono text-[11px] text-muted-foreground" title={match.path}>
                  {match.path}:{match.line}:{match.column}
                </p>
                <p class="truncate font-mono text-[11px] text-foreground">{match.preview.text}</p>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={view().outcome === "searched" && view().matches.length === 0}>
        <p class="text-muted-foreground">No matches.</p>
      </Show>
      <Show when={view().more}>
        <p class="text-muted-foreground">More results were not returned.</p>
      </Show>
      <Diagnostics result={view().result} foldLong={view().outcome !== "refused"} />
    </div>
  );
}

interface ResolveTargetEntry {
  readonly outcome: "resolved" | "ambiguous" | "none-fits";
  readonly decidedBy: "address" | "name" | "classifier" | "no-candidates";
  readonly offered: number;
  readonly noneFits: number | null;
  readonly matches: readonly {
    readonly address: string;
    readonly probability: number;
    readonly kind: string;
    readonly label: string;
    readonly module: string;
    readonly component?: string;
  }[];
}

function probability(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= 1;
}

/** A completed resolve_target result (classifier helper), decoded field by field; anything else stays generic. */
function resolveTargetOf(part: HelmToolCall): ResolveTargetEntry | null {
  const detail = record(detailsOf(part));
  if (part.toolName !== "resolve_target" || detail?.mcpTool !== part.toolName) return null;
  try {
    const row = mcpObjectOf(detail.result);
    if (
      row?.revision !== 1 ||
      !["resolved", "ambiguous", "none-fits"].includes(String(row.outcome)) ||
      !["address", "name", "classifier", "no-candidates"].includes(String(row.decidedBy)) ||
      !Number.isSafeInteger(row.offered) ||
      (row.offered as number) < 0 ||
      !(row.noneFits === null || probability(row.noneFits)) ||
      !Array.isArray(row.matches)
    )
      return null;
    const matches: ResolveTargetEntry["matches"][number][] = [];
    for (const item of row.matches) {
      const match = record(item);
      const module = string(record(match?.module)?.path);
      const component =
        match?.component === undefined ? undefined : string(record(match.component)?.name);
      if (
        match === null ||
        typeof match.address !== "string" ||
        !probability(match.probability) ||
        typeof match.kind !== "string" ||
        typeof match.label !== "string" ||
        module === undefined ||
        (match.component !== undefined && component === undefined)
      )
        return null;
      matches.push({
        address: match.address,
        probability: match.probability,
        kind: match.kind,
        label: match.label,
        module,
        ...(component === undefined ? {} : { component }),
      });
    }
    return {
      outcome: row.outcome as ResolveTargetEntry["outcome"],
      decidedBy: row.decidedBy as ResolveTargetEntry["decidedBy"],
      offered: row.offered as number,
      noneFits: row.noneFits as number | null,
      matches,
    };
  } catch {
    return null;
  }
}

const DECIDED_BY: Readonly<Record<ResolveTargetEntry["decidedBy"], string>> = {
  address: "decided by the address",
  name: "decided by an exact name",
  classifier: "ranked by the classifier",
  "no-candidates": "no candidate sites",
};

function ResolveTargetHelper(props: { readonly entry: ResolveTargetEntry }): JSX.Element {
  const entry = () => props.entry;
  return (
    <div
      data-classifier-helper="resolve_target"
      data-outcome={entry().outcome}
      class="mt-2 space-y-1.5 text-xs"
    >
      <p class="text-muted-foreground">
        Classifier helper: {entry().outcome},{" "}
        {entry().decidedBy === "classifier"
          ? `ranked by the classifier over ${String(entry().offered)} candidates offered`
          : DECIDED_BY[entry().decidedBy]}
        {entry().noneFits === null ? "" : `; none fits ${classifierPercent(entry().noneFits!)}`}
      </p>
      <Show when={entry().matches.length > 0}>
        <ul class="divide-y divide-border overflow-hidden rounded-md border border-border bg-background">
          <For each={entry().matches}>
            {(match) => (
              <li
                data-classifier-helper-match={match.address}
                class="flex min-w-0 items-baseline gap-2 px-2.5 py-1.5"
              >
                <span class="min-w-0 flex-1">
                  <span class="text-foreground">{match.label}</span>{" "}
                  <span class="text-muted-foreground">({match.kind})</span>
                  <span class="block truncate font-mono text-[11px] text-muted-foreground">
                    {match.module}
                    {match.component === undefined ? "" : ` · ${match.component}`}
                  </span>
                </span>
                <span class="shrink-0 tabular-nums text-foreground">
                  {classifierPercent(match.probability)}
                </span>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
}

/** The characters a script output shows; past it the block says it was cut. */
const OUTPUT_MAX_CHARS = 20_000;

function BashOutput(props: {
  readonly label: string;
  readonly output: BashOutputView;
}): JSX.Element {
  const highlighter = usePanelHighlighter();
  return (
    <div
      data-helm-bash-output={props.label}
      data-long={props.output.long ? "" : undefined}
      class="mt-2"
    >
      <CodeBlock
        code={props.output.text.endsWith("\n") ? props.output.text.slice(0, -1) : props.output.text}
        language="text"
        compact
        wrap
        previewLines={PANEL_CODE_LINES}
        maxChars={OUTPUT_MAX_CHARS}
        label={props.output.long ? `${props.label}, ${props.output.lines} lines` : props.label}
        highlighter={highlighter}
      />
    </div>
  );
}

function BashPaths(props: {
  readonly label: string;
  readonly paths: readonly string[];
}): JSX.Element {
  return (
    <Show when={props.paths.length > 0}>
      <div
        data-helm-bash-discarded=""
        class="mt-2 flex min-w-0 flex-wrap items-baseline gap-1.5 text-muted-foreground"
      >
        {props.label}
        <PathChips paths={props.paths} />
      </div>
    </Show>
  );
}

/** What a script printed and which writes it left unsubmitted. */
function BashRunOutput(props: { readonly run: BashRunView }): JSX.Element {
  return (
    <>
      <Show when={props.run.exitCode !== 0}>
        <p class="text-destructive">Exit code {props.run.exitCode}</p>
      </Show>
      <Show when={props.run.stdout}>
        {(output) => <BashOutput label="stdout" output={output()} />}
      </Show>
      <Show when={props.run.stderr}>
        {(output) => <BashOutput label="stderr" output={output()} />}
      </Show>
      <Show when={props.run.truncated}>
        <p class="mt-2 text-muted-foreground">Output truncated to fit the result bound.</p>
      </Show>
      <BashPaths label="Writes not submitted" paths={props.run.discardedPaths} />
    </>
  );
}

function BashCard(props: {
  readonly part: HelmToolCall;
  readonly view: BashCardView;
  readonly consent: boolean;
}): JSX.Element {
  const result = () => props.view.result;
  const ran = () => {
    const r = result();
    return r.kind === "ran" ? r : null;
  };
  const refused = () => {
    const r = result();
    return r.kind === "refused" ? r : null;
  };
  const dryRun = () => {
    const r = result();
    return r.kind === "dry-run" ? r : null;
  };
  const highlighter = usePanelHighlighter();
  return (
    <>
      <Show when={props.view.script}>
        {(script) => (
          <div data-helm-bash-script="" class="mt-2 text-xs">
            <CodeBlock
              code={script()}
              language="bash"
              compact
              wrap
              previewLines={PANEL_CODE_LINES}
              label={props.view.view === undefined ? "Script" : `Script, ${props.view.view} view`}
              highlighter={highlighter}
            />
          </div>
        )}
      </Show>
      <Show when={ran()}>
        {(value) => (
          <div data-helm-bash-run={String(value().run.exitCode)} class="mt-2 text-xs">
            <BashRunOutput run={value().run} />
            <Show when={value().run.edit}>
              {(edit) => (
                <TargetMutation part={props.part} result={edit()} consent={props.consent} />
              )}
            </Show>
            <Diagnostics
              result={{
                diagnostics: {
                  items: value().diagnostics.items,
                  omittedCount: value().diagnostics.omittedCount,
                },
              }}
            />
          </div>
        )}
      </Show>
      <Show when={dryRun()}>
        {(value) => (
          <DryRunOutcome view={value().dryRun}>
            <BashRunOutput run={value().run} />
            <Diagnostics
              result={{
                diagnostics: {
                  items: value().diagnostics.items,
                  omittedCount: value().diagnostics.omittedCount,
                },
              }}
            />
          </DryRunOutcome>
        )}
      </Show>
      <Show when={refused()}>
        {(value) => (
          <div data-helm-bash-refused={value().outcome} class="mt-2 text-xs">
            <p class="text-destructive">Refused: nothing was submitted</p>
            <BashPaths label="Writes not submitted" paths={value().discardedPaths} />
            <Diagnostics
              result={{
                diagnostics: {
                  items: value().diagnostics.items,
                  omittedCount: value().diagnostics.omittedCount,
                },
              }}
            />
          </div>
        )}
      </Show>
    </>
  );
}

/** A served diagnostic explanation: its meaning, then the facts a repair needs. */
function ExplanationCard(props: { readonly view: DiagnosticExplanationView }): JSX.Element {
  const view = () => props.view;
  const facts = (): readonly (readonly [string, string])[] =>
    [
      ["Fault", view().fault],
      ["Repair", view().repairId],
      ["Guidance", view().topic],
      ["Agent action", view().agentAction?.replaceAll("-", " ") ?? null],
    ].flatMap(([name, value]) => (value === null ? [] : [[name!, value] as const]));
  return (
    <div data-helm-explanation={view().code} class="mt-2 space-y-2 text-xs">
      <div class="rounded-lg border border-border bg-background px-3 py-2 text-foreground">
        <Markdown text={view().meaning} final class="text-[13px] leading-relaxed" />
      </div>
      <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
        <For each={facts()}>
          {([name, value]) => (
            <>
              <dt class="text-muted-foreground">{name}</dt>
              <dd class="min-w-0 break-words font-mono text-[11px] text-foreground">{value}</dd>
            </>
          )}
        </For>
      </dl>
    </div>
  );
}

/** What `load_tools` made callable, as chips. */
function LoadedTools(props: { readonly view: LoadedToolsView }): JSX.Element {
  return (
    <div data-helm-loaded-tools="" class="mt-2 space-y-1.5 text-xs">
      <Show when={props.view.loaded.length > 0}>
        <PathChips paths={props.view.loaded} />
      </Show>
      <Show when={props.view.alreadyLoaded.length > 0}>
        <div class="flex min-w-0 flex-wrap items-baseline gap-1.5 text-muted-foreground">
          Already loaded
          <PathChips paths={props.view.alreadyLoaded} />
        </div>
      </Show>
    </div>
  );
}

/**
 * The paths an expanded row's body titles itself (read ranges, listed files, search matches,
 * module diffs, a requested change, a dry run's changes), so the row need not repeat them.
 */
export function bodyPaths(part: HelmToolCall): ReadonlySet<string> {
  const paths = new Set<string>();
  const observation = observationOf(part);
  if (observation !== null)
    for (const row of [...observation.files, ...observation.ranges, ...observation.matches])
      paths.add(row.path);
  const target = part.toolName === "bash" ? null : targetOutcomeOf(part);
  if (target !== null) for (const module of moduleChangesOf(target.modules)) paths.add(module.path);
  if (target !== null || sourceTools.has(part.toolName)) {
    const patch = requestedPatch(part.args);
    if (patch !== undefined)
      for (const match of patch.matchAll(new RegExp(PATCH_FILE.source, "gmu")))
        paths.add(match[1]!.trim());
    for (const row of requestedReplacement(part.args)) paths.add(row.path);
  }
  if (dryRunTools.has(part.toolName))
    for (const path of dryRunOf(part)?.changed ?? []) paths.add(path);
  return paths;
}

const sourceTools = new Set(["apply_patch", "source_edit", "accept_draft", "discard_draft"]);
const dryRunTools = new Set([...sourceTools, "application_write"]);

/**
 * One line per tool call (application transcripts): the tool name and its status. Questions
 * the call asked, and the rows it holds for the person to confirm, still render below it.
 */
export function ToolLine(props: { readonly part: HelmToolCall }): JSX.Element {
  return (
    <div
      data-conversation-tool={props.part.toolName}
      data-status={props.part.status}
      data-tool-call-id={props.part.toolCallId}
      class="text-xs"
    >
      <div class="flex min-w-0 items-center gap-2 text-muted-foreground">
        <span class="min-w-0 truncate font-mono">{props.part.toolName}</span>
        <span>{props.part.status}</span>
      </div>
      <Show when={props.part.interruption}>
        <p class="text-warning-foreground">Interrupted: {props.part.interruption}</p>
      </Show>
      <QuestionCard toolCallId={props.part.toolCallId} title />
      <QuestionResolution part={props.part} />
      <Show when={questionReplyOf(props.part)}>
        {(text) => (
          <p data-question-reply="" class="whitespace-pre-wrap break-words">
            You replied: {text()}
          </p>
        )}
      </Show>
      <Show when={rowHoldOf(props.part)}>{(view) => <RowDeleteConfirm view={view()} title />}</Show>
    </div>
  );
}

/**
 * A tool call's Karst facts, the body of its expanded row: its question, the saved program, the
 * gate's outcome with the requested change and module diffs, a dry run, an observation, a script,
 * the classifier helper, guidance, and the notes on an interrupted or summarized call. Diagnostics
 * always show. Registry-style dispatch over the live Karst roster; anything else shows only in
 * the row's "Technical details". With `consent` false it renders no answerable control: no
 * `QuestionCard`, no `MisfitConfirm` and no `RowDeleteConfirm` (a host outside the chat, such as
 * Helm's side panel).
 */
export function ToolBody(props: {
  readonly part: HelmToolCall;
  readonly consent: boolean;
}): JSX.Element {
  const input = () => (props.part.args !== undefined ? props.part.args : props.part.argsText);
  // A `bash` row's edit shows inside its script card.
  const targetSource = () => (props.part.toolName === "bash" ? null : targetOutcomeOf(props.part));
  const dryRunSource = () => (dryRunTools.has(props.part.toolName) ? dryRunOf(props.part) : null);
  const observation = () => observationOf(props.part);
  const resolveTarget = () => resolveTargetOf(props.part);
  const bash = () => (props.part.toolName === "bash" ? bashCardView(props.part) : null);
  // A saved program opens where the view's program links show it (the Helm
  // panel: its workspace, on the Other tab); without links the row names it as plain text.
  const links = useContext(ProgramLinksContext);
  const saved = () => programSaveOf(props.part);
  const nested = () =>
    "parentToolCallId" in props.part ? (props.part as HelmNestedToolCall) : undefined;
  return (
    <div data-helm-tool-body={props.part.toolName}>
      <Show when={props.consent}>
        <QuestionCard toolCallId={props.part.toolCallId} bare />
      </Show>
      <Show when={saved()}>
        {(save) => (
          <div
            data-helm-program-save={save().programId}
            class="mt-2 flex items-center gap-2 text-xs"
          >
            <span class="min-w-0 flex-1 truncate">
              Saved program <span class="font-mono">{save().programId}</span>
            </span>
            <Show when={links}>
              {(open) => (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  data-helm-action="open-tool"
                  data-program={save().programId}
                  onClick={() => open().open(save().programId)}
                >
                  Open tool
                </Button>
              )}
            </Show>
          </div>
        )}
      </Show>
      <Show when={targetSource()}>
        {(value) => <TargetMutation part={props.part} result={value()} consent={props.consent} />}
      </Show>
      <Show when={props.consent && rowHoldOf(props.part)}>
        {(view) => <RowDeleteConfirm view={view()} />}
      </Show>
      <Show when={dryRunSource()}>
        {(value) => (
          <DryRunOutcome view={value()}>
            <Diagnostics result={mcpResultOf(props.part)} />
          </DryRunOutcome>
        )}
      </Show>
      <Show when={!targetSource() && sourceTools.has(props.part.toolName)}>
        <RequestedChange request={input()} />
      </Show>
      <Show when={!targetSource() && observation()}>
        {(value) => <ObservationCard view={value()} />}
      </Show>
      <Show when={bash()}>
        {(view) => <BashCard part={props.part} view={view()} consent={props.consent} />}
      </Show>
      <Show when={resolveTarget()}>{(value) => <ResolveTargetHelper entry={value()} />}</Show>
      <Show when={explanationOf(props.part)}>{(view) => <ExplanationCard view={view()} />}</Show>
      <Show when={loadedToolsOf(props.part)}>{(view) => <LoadedTools view={view()} />}</Show>
      <Show when={guidanceTextOf(props.part)}>
        {(text) => (
          <div
            data-helm-guidance=""
            class="mt-2 rounded-lg border border-border bg-background px-3 py-2 text-foreground"
          >
            <Markdown text={text()} final class="text-[13px] leading-relaxed" />
          </div>
        )}
      </Show>
      <Show when={props.part.interruption}>
        <p class="mt-1 text-xs text-warning-foreground">Interrupted: {props.part.interruption}</p>
      </Show>
      <Show when={nested()?.summaryOnly && props.part.result === undefined}>
        <p class="mt-1 text-xs text-muted-foreground">
          Result unavailable: Pi persisted only the child call summary.
        </p>
      </Show>
      <Show when={nested()?.argumentsBytes !== undefined && props.part.args === undefined}>
        <p class="mt-1 text-xs text-muted-foreground">
          Arguments omitted ({nested()?.argumentsBytes} bytes).
        </p>
      </Show>
      <Show when={nested()?.error}>
        {(error) => (
          <p class="mt-1 text-xs text-destructive">Recorded error (may be truncated): {error()}</p>
        )}
      </Show>
      <Show when={props.part.nestedCallsComplete === false}>
        <p class="mt-1 text-xs text-muted-foreground">
          Child summary incomplete: calls, arguments, or final statuses may be unavailable.
        </p>
      </Show>
    </div>
  );
}
