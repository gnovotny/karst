import type { ClientRevisionBootDiagnostic, LibraryBindingV1 } from "@karst/atlas";
import { blockPartialPreviewInteraction } from "@karst/client-runtime/partial-preview-interaction";
import type { ClientStore } from "@karst/client-runtime/application-client";
import { workMark } from "@karst/crypto/work";
import {
  PREVIEW_PATH_V1,
  PREVIEW_RESPONSE_MAX_BYTES,
  PREVIEW_STYLE_MAX_BYTES,
  PREVIEW_STYLE_HEADER_V1,
  PREVIEW_STYLE_PATH_V1,
  ownPreviewResponseV1,
  type PreviewCarriedV1,
} from "./preview-protocol";
import { type PreviewFocusV1, type PreviewReleaseFollowV1 } from "./preview-focus";
import type { PreviewFollowV1, PreviewOverlayMountV1 } from "./preview-follow";
import type { PreviewIndicatorTargetV1 } from "./preview-indicator";
import type { PreviewRevealV1 } from "./preview-reveal";
import type { ProjectDocumentHostDiagnostic } from "./project-document-host";
import {
  INTERPRETED_HAVE_HEADER_V1,
  PROJECT_BROWSER_CLIENT_HEADER,
  PROJECT_BROWSER_PROJECT_HEADER,
  PROJECT_BROWSER_PUBLICATION_HEADER,
  PROJECT_BROWSER_REVISION_HEADER,
  PROJECT_BROWSER_STYLESHEET_HEADER,
  PROJECT_BROWSER_VERSION_HEADER,
  type ProjectBrowserReleaseV1,
} from "./project-browser-protocol";

interface PreviewLibrary {
  readonly installedClientImagePort: {
    current(): { installation: { _$clientStore: ClientStore } } | undefined;
  };
  /** The record the store runs, named as `have`; null when it runs none. */
  interpretedRecordOf(store: ClientStore): string | null;
  /**
   * Install the preview's successor message as a provisional transaction, with what the preview
   * carries beside it and the namespaces of its loaded library link by installed library id;
   * false when it cannot run in place or this page cannot install what it carries.
   */
  previewInterpretedSuccessor(
    store: ClientStore,
    message: Readonly<Record<string, unknown>>,
    carried: PreviewCarriedV1,
    namespaces?: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
  ): boolean;
  revertClientPreview(store: ClientStore, epoch?: string): void;
  /**
   * Mounts a slot of the open preview with given props into a shell element (the follower's
   * overlay), in an interpreter instance of its own; a library released before it has none.
   */
  mountPreviewOverlay?(
    installation: object,
    request: Parameters<PreviewOverlayMountV1>[0],
  ): (() => void) | undefined;
  /** The shared library loader: claims the link's binding, verifies every module, imports the link. */
  prepareProgramLibraries?(
    libraries: NonNullable<PreviewCarriedV1["libraries"]>,
  ): Promise<
    ReadonlyMap<
      string,
      Readonly<{ installedLibraryId: string; namespace: Readonly<Record<string, unknown>> }>
    >
  >;
}
/**
 * The mounted document's stylesheet for an agent preview (the release installer owns the host). At
 * most one preview adoption is open; it is never committed, and a release rolls it back before it
 * adopts its own sheet.
 */
export interface PreviewStylePortV1 {
  /** A new constructed sheet holding `css`; rejects when it cannot be built. */
  parse(css: string): Promise<object>;
  /** The sheet the open preview adoption installed, or undefined. */
  adopted(): object | undefined;
  /**
   * Adopt `sheet` (CSS content id `cssContentId`) in place of the release's sheet, with no
   * adoption open. A refusal with `predecessorIntact` left the document's sheets as they were.
   */
  adopt(
    cssContentId: string,
    sheet: object,
  ):
    | { readonly ok: true }
    | {
        readonly ok: false;
        readonly diagnostic: ProjectDocumentHostDiagnostic;
        readonly predecessorIntact: boolean;
      };
  /** Restore the exact sheets the open adoption replaced; ok when none is open. */
  rollback():
    | { readonly ok: true }
    | { readonly ok: false; readonly diagnostic: ProjectDocumentHostDiagnostic };
}

/** A failed adoption or restore as the coded error `previewRefusalDiagnosticV1` reports. */
class PreviewStyleError extends Error {
  readonly code: string;
  readonly fault: string;
  readonly repairId = "report-system-fault";
  readonly params: Readonly<{ reason: string }>;
  constructor(
    diagnostic: ProjectDocumentHostDiagnostic,
    /** The document's sheets are unknown: the page stops instead of showing a refusal. */
    readonly stop: boolean,
  ) {
    super(diagnostic.message);
    this.code = diagnostic.code;
    this.fault = diagnostic.fault;
    this.params = Object.freeze({ reason: diagnostic.reason });
  }
}

const sameRelease = (a: ProjectBrowserReleaseV1, b: ProjectBrowserReleaseV1): boolean =>
  a.projectId === b.projectId &&
  a.versionId === b.versionId &&
  a.publicationRef === b.publicationRef &&
  a.revision.digest === b.revision.digest &&
  a.stylesheet.digest === b.stylesheet.digest;

/** A refused preview's diagnostic: the installed library's coded refusal keeps its own code and repair. */
export function previewRefusalDiagnosticV1(error: unknown): ClientRevisionBootDiagnostic {
  const coded =
    error instanceof Error
      ? (error as Error & { code?: unknown; fault?: unknown; repairId?: unknown; params?: unknown })
      : undefined;
  if (
    coded !== undefined &&
    typeof coded.code === "string" &&
    /^KST_[A-Z0-9_]+$/.test(coded.code) &&
    (coded.fault === "user" || coded.fault === "system") &&
    typeof coded.repairId === "string" &&
    typeof coded.params === "object" &&
    coded.params !== null
  ) {
    return Object.freeze({
      code: coded.code,
      fault: coded.fault,
      repairId: coded.repairId,
      message: coded.message,
      params: coded.params as ClientRevisionBootDiagnostic["params"],
    });
  }
  return Object.freeze({
    code: "KST_INTERPRETER_EVALUATION_INVALID",
    fault: "system",
    repairId: "reload-exact-predecessor",
    message: error instanceof Error ? error.message : "preview qualification refused",
    params: Object.freeze({ reason: "preview-qualification" }),
  });
}

/** The feed uses this document's actual installed native library and store. */
export function createPreviewController(input: {
  readonly fetch: typeof fetch;
  readonly document?: Document;
  readonly browserClientId: string;
  readonly installed: () => ProjectBrowserReleaseV1 | undefined;
  readonly eligible: () => boolean;
  readonly stopped: (error: unknown) => void;
  readonly refused?: (error: unknown) => void;
  readonly status?: (status: "streaming/unsaved" | "saved") => void;
  /** Brackets each preview install, which can change the mounted application's DOM. */
  readonly change?: (
    change: { readonly phase: "begin" } | { readonly phase: "end"; readonly committed: boolean },
  ) => void;
  /** Adopts a styled preview's sheet; without it a preview that names a style is refused. */
  readonly style?: PreviewStylePortV1;
  /**
   * Whether this document loads a library link of `binding` in place: false when it evaluated
   * another partition or extension (an earlier preview's or release's) than the link names.
   */
  readonly libraryLoads?: (binding: LibraryBindingV1) => boolean;
  /** Told each installed candidate's call and focus, and how its call ended. */
  readonly follow?: PreviewFollowV1;
  /**
   * The stream indicator: after each install it points at `target(focus)`, scrolling it into view
   * while the follower `scrolls` for the candidate's call (`site` for a site's element, `element`
   * for the focus file's first one); a focus with no component or no target on this page, and
   * every revert, rest it.
   */
  readonly indicator?: {
    readonly target: (focus: PreviewFocusV1) => PreviewIndicatorTargetV1 | undefined;
    readonly point: (
      element: Element,
      label: string,
      scroll: "site" | "element" | undefined,
    ) => void;
    readonly rest: () => void;
  };
  /**
   * The reveal: released before each install and on every revert, told each installed candidate
   * after the follower (`preview-reveal.ts`).
   */
  readonly reveal?: PreviewRevealV1;
}) {
  const libraries = new Map<PreviewLibrary, number>();
  let generation = 0;
  let tail = Promise.resolve();
  let disposed = false;
  let unblock: (() => void) | undefined;
  /**
   * An `invalidated` refresh is outstanding: the gateway may have ended the call's preview without
   * a save, and its `saved` answer then ends the call for the follower.
   */
  let ending = false;
  const interaction = (partial: boolean): void => {
    const document = input.document ?? globalThis.document;
    if (partial && unblock === undefined && document?.body !== undefined)
      unblock = blockPartialPreviewInteraction(document);
    if (!partial) {
      unblock?.();
      unblock = undefined;
    }
  };
  /** The open preview's parsed candidate sheet, by CSS content id: an equal answer reuses it. */
  let parsed: { readonly id: string; readonly sheet: object } | undefined;
  const rollbackStyle = (): void => {
    const result = input.style?.rollback();
    if (result !== undefined && !result.ok) throw new PreviewStyleError(result.diagnostic, true);
  };
  /** The interpreter preview first, then the sheet its adoption replaced, in one task. */
  const revert = (): void => {
    // First, so a revert that throws leaves no mark either.
    input.indicator?.rest();
    // Before the re-run: the saved record renders no held element.
    input.reveal?.reverted();
    try {
      for (const library of libraries.keys()) {
        const current = library.installedClientImagePort.current();
        if (current !== undefined) library.revertClientPreview(current.installation._$clientStore);
      }
    } finally {
      parsed = undefined;
      rollbackStyle();
    }
    interaction(false);
    input.status?.("saved");
  };
  const refresh = (reason: "changed" | "invalidated" = "invalidated"): Promise<void> => {
    const version = ++generation;
    // A replacement retains the current display while fetched; cancellation/saved movement
    // invalidates it immediately, including an outstanding fetch.
    if (reason === "invalidated") {
      ending = true;
      try {
        revert();
      } catch (error) {
        input.stopped(error);
        return Promise.resolve();
      }
    }
    tail = tail
      .then(async () => {
        if (disposed || version !== generation || !input.eligible()) return;
        const release = input.installed();
        if (release === undefined) return;
        const headersFor = (have: string | null) =>
          new Headers({
            [PROJECT_BROWSER_CLIENT_HEADER]: input.browserClientId,
            [PROJECT_BROWSER_PROJECT_HEADER]: release.projectId,
            [PROJECT_BROWSER_VERSION_HEADER]: release.versionId,
            [PROJECT_BROWSER_PUBLICATION_HEADER]: release.publicationRef,
            [PROJECT_BROWSER_REVISION_HEADER]: release.revision.digest,
            [PROJECT_BROWSER_STYLESHEET_HEADER]: release.stylesheet.digest,
            [INTERPRETED_HAVE_HEADER_V1]: have ?? "none",
            accept: "application/json",
          });
        const current = (): boolean =>
          !disposed &&
          version === generation &&
          input.eligible() &&
          input.installed() !== undefined &&
          sameRelease(release, input.installed()!);
        let applied = false;
        let focus: PreviewFocusV1 | undefined;
        let callId: string | undefined;
        let overlay: PreviewOverlayMountV1 | undefined;
        // Each installed library's store names its own running record: the message is computed against it.
        for (const library of libraries.keys()) {
          const installed = library.installedClientImagePort.current();
          if (installed === undefined) continue;
          const store = installed.installation._$clientStore;
          const read = async () => {
            const response = await input.fetch(PREVIEW_PATH_V1, {
              headers: headersFor(library.interpretedRecordOf(store)),
              cache: "no-store",
            });
            if (!response.ok) return undefined;
            const bytes = new Uint8Array(await response.arrayBuffer());
            if (bytes.byteLength > PREVIEW_RESPONSE_MAX_BYTES)
              throw new RangeError("preview exceeds its bound");
            return ownPreviewResponseV1(JSON.parse(new TextDecoder().decode(bytes)));
          };
          const value = await read();
          if (value === undefined) {
            revert();
            return;
          }
          if (!current()) return;
          if (value.kind === "saved") {
            revert();
            if (ending) {
              ending = false;
              input.follow?.ended(false);
            }
            return;
          }
          ending = false;
          // A new candidate stylesheet is fetched and parsed before anything is installed.
          if (value.style !== undefined && parsed?.id !== value.style.cssContentId) {
            if (input.style === undefined)
              throw new TypeError("this page cannot adopt a preview's stylesheet");
            const id = value.style.cssContentId;
            const headers = headersFor(library.interpretedRecordOf(store));
            headers.set(PREVIEW_STYLE_HEADER_V1, id);
            headers.set("accept", "text/css");
            const answered = await input.fetch(PREVIEW_STYLE_PATH_V1, {
              headers,
              cache: "no-store",
            });
            // A newer refresh owns the display: a stale miss leaves it alone.
            if (!answered.ok) {
              if (current()) revert();
              return;
            }
            const css = new Uint8Array(await answered.arrayBuffer());
            if (css.byteLength > PREVIEW_STYLE_MAX_BYTES)
              throw new RangeError("preview stylesheet exceeds its bound");
            const sheet = await input.style.parse(new TextDecoder().decode(css));
            if (!current()) return;
            parsed = { id, sheet };
          }
          // A candidate binding a library the saved link lacks carries its link: loaded, every
          // module's hash verified, before anything is installed. Evaluated modules stay loaded
          // after the preview ends; its release, under the same link, imports none again.
          let namespaces: Map<string, Readonly<Record<string, unknown>>> | undefined;
          if (value.carried.libraries !== undefined) {
            if (library.prepareProgramLibraries === undefined)
              throw new TypeError("this page cannot load a preview's libraries");
            const closure = value.carried.libraries;
            // The delivery compares the link with the saved one only; this document may hold
            // another extension already. Such a candidate is held here, the last paint kept, and
            // its release reloads the document.
            if (input.libraryLoads?.(closure.binding) === false) {
              workMark("browser-shell.preview.library-held");
              // A library before this one installed the candidate: the page goes back to its
              // release whole rather than show the candidate in part.
              if (applied) revert();
              return;
            }
            let loaded: Awaited<ReturnType<typeof library.prepareProgramLibraries>>;
            try {
              loaded = await library.prepareProgramLibraries(closure);
            } catch (error) {
              // A release or cancel drops the preview's modules without a notice: a load failing
              // once the preview left reverts quietly; one whose link still stands refuses.
              if (!current()) return;
              const again = await read();
              if (!current()) return;
              if (
                again?.kind === "preview" &&
                again.carried.libraries?.link.hash === closure.link.hash
              )
                throw error;
              revert();
              return;
            }
            if (!current()) return;
            namespaces = new Map(
              [...loaded.values()].map((root) => [root.installedLibraryId, root.namespace]),
            );
          }
          const sheet = value.style === undefined ? undefined : parsed!.sheet;
          const binding = value.successor.binding as
            | { partialProjectionId?: unknown; epoch?: unknown; callId?: unknown }
            | undefined;
          // The runtime validates the binding before execution. Acquire the interaction fence first
          // so DOM made during the transaction (including portals) is never briefly interactive.
          interaction(binding?.partialProjectionId !== undefined);
          // The message's binding names the release; the library refuses one for another release's record.
          input.change?.({ phase: "begin" });
          // The candidate's render runs with nothing held; `painted` holds again after it.
          input.reveal?.release();
          let previewed: boolean;
          try {
            // In this task: the candidate's sheet replaces the open one (or the release's), then
            // the candidate's code runs, so its DOM is never painted under another sheet.
            if (input.style !== undefined && input.style.adopted() !== sheet) {
              rollbackStyle();
              if (sheet !== undefined) {
                const adopted = input.style.adopt(value.style!.cssContentId, sheet);
                if (!adopted.ok)
                  throw new PreviewStyleError(adopted.diagnostic, !adopted.predecessorIntact);
              }
            }
            previewed = library.previewInterpretedSuccessor(
              store,
              value.successor,
              value.carried,
              namespaces,
            );
          } catch (error) {
            input.change?.({ phase: "end", committed: false });
            throw error;
          }
          input.change?.({ phase: "end", committed: previewed });
          // A candidate the running instance cannot take in place, or whose carried values this
          // page cannot install, has no preview; its save mounts it.
          if (!previewed) {
            revert();
            return;
          }
          applied = true;
          focus = value.focus;
          callId = typeof binding?.callId === "string" ? binding.callId : undefined;
          // The library that installed the candidate mounts its components.
          overlay =
            typeof library.mountPreviewOverlay !== "function"
              ? undefined
              : (request) => library.mountPreviewOverlay!(installed.installation, request);
          // The work counters' time this library's DOM took the candidate (`live-edit.mjs`
          // `visibleBy`), before the next library's fetch.
          workMark("browser.preview-applied", {
            epoch: typeof binding?.epoch === "string" ? binding.epoch : undefined,
          });
        }
        if (!applied) throw new TypeError("preview has no installed interpreter owner");
        // A save/cancel while the exchange awaited cannot leave a stale candidate visible.
        if (!current()) revert();
        else {
          input.status?.("streaming/unsaved");
          if (callId !== undefined) input.follow?.painted(callId, focus, overlay);
          // The overlay shows this focus: nothing of the page under it is held open, pointed at
          // or scrolled for it.
          const overlaid = input.follow?.overlaid?.() === true;
          input.reveal?.painted(callId, overlaid ? undefined : focus);
          const indicator = input.indicator;
          const target = focus === undefined || overlaid ? undefined : indicator?.target(focus);
          if (target === undefined) indicator?.rest();
          else
            indicator!.point(
              target.element,
              target.label,
              callId === undefined || input.follow?.scrolls?.() !== true
                ? undefined
                : target.site
                  ? "site"
                  : "element",
            );
        }
      })
      .catch((error) => {
        // The document's sheets are unknown after a failed restore: no revert can repair them.
        if (error instanceof PreviewStyleError && error.stop) {
          input.indicator?.rest();
          input.stopped(error);
          return;
        }
        try {
          revert();
        } catch (failure) {
          input.stopped(failure);
          return;
        }
        if (!disposed && version === generation && input.eligible()) input.refused?.(error);
      });
    return tail;
  };
  return Object.freeze({
    refresh,
    /**
     * A release replaced the displayed candidate: as {@link invalidate}; the follower ends it saved,
     * following the release's `follow` when this page painted nothing of its call.
     */
    released(follow?: PreviewReleaseFollowV1): void {
      generation += 1;
      ending = false;
      try {
        revert();
      } catch (error) {
        input.stopped(error);
      }
      input.follow?.ended(true, follow);
    },
    /** Revert the displayed candidate and drop an outstanding fetch, requesting nothing. */
    invalidate(): void {
      generation += 1;
      try {
        revert();
      } catch (error) {
        input.stopped(error);
      }
    },
    bindLibrary(namespace: Readonly<Record<string, unknown>>): () => void {
      if (
        typeof namespace.previewInterpretedSuccessor !== "function" ||
        typeof namespace.interpretedRecordOf !== "function" ||
        typeof namespace.revertClientPreview !== "function" ||
        namespace.installedClientImagePort === undefined
      )
        return () => undefined;
      const library = namespace as unknown as PreviewLibrary;
      libraries.set(library, (libraries.get(library) ?? 0) + 1);
      let bound = true;
      return () => {
        if (!bound) return;
        bound = false;
        const count = libraries.get(library)!;
        if (count === 1) {
          generation += 1;
          input.reveal?.reverted();
          try {
            try {
              const current = library.installedClientImagePort.current();
              if (current !== undefined)
                library.revertClientPreview(current.installation._$clientStore);
            } finally {
              if (libraries.size === 1) {
                parsed = undefined;
                rollbackStyle();
              }
            }
          } catch (error) {
            input.stopped(error);
          }
          libraries.delete(library);
          if (libraries.size === 0) {
            interaction(false);
            input.indicator?.rest();
            input.status?.("saved");
          }
        } else libraries.set(library, count - 1);
      };
    },
    dispose() {
      disposed = true;
      generation += 1;
      try {
        revert();
      } catch (error) {
        input.stopped(error);
      }
    },
  });
}
