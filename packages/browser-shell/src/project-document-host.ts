/**
 * Normal-document application host. The project mount is an ordinary element
 * in the shell document and the one prepared project stylesheet is installed
 * on that document. Candidate DOM and CSS stay off-live until the existing
 * append-new / sweep-old activation transaction commits them together.
 * Refusals are KST_STYLE_ACTIVATION_FAILED `cssom-apply-failure`; no path throws given a
 * well-formed `options`.
 */

import { applyColorMode } from "@karst/catalog/color-mode";
import type { StyleRevisionId } from "@karst/client-runtime/style-revision";

/** Marker attribute on the single application mount element. */
export const APP_HOST_ATTRIBUTE = "data-app-host";

/** Marker attribute on the same ordinary document mount. */
export const APP_MOUNT_ATTRIBUTE = "data-app-mount";

/** The sheet capability consumed by document adoption. */
export interface ProjectStyleSheetLike {
  replaceSync(cssText: string): void;
}

/** A prepared project stylesheet and the style revision it carries. */
export interface PreparedProjectStyle {
  readonly styleId: StyleRevisionId;
  readonly sheet: ProjectStyleSheetLike;
}

/** A real Document's adopted-stylesheets array or a test double for it. */
export interface AdoptedSheetsHost {
  adoptedStyleSheets: readonly ProjectStyleSheetLike[];
}

/** Local structural mirror of the KST_STYLE_ACTIVATION_FAILED activation-failure shape. */
export interface ProjectDocumentHostDiagnostic {
  readonly code: "KST_STYLE_ACTIVATION_FAILED";
  readonly fault: "system";
  readonly reason: "cssom-apply-failure";
  readonly message: string;
}

export interface ProjectDocumentHostOptions {
  /** Injected, never discovered — no ambient `document`. */
  readonly document: Document;
  /** Shell element the ordinary project mount is appended to. */
  readonly container: Element;
  /** Prepared project stylesheet; omitted only by tests and pre-style boots. */
  readonly style?: PreparedProjectStyle;
  /** Resolve document stylesheet adoption (jsdom has no native array). */
  readonly adoptedSheetsHost?: (document: Document) => AdoptedSheetsHost | undefined;
  /**
   * The document's linked release stylesheet (`data-release-stylesheet`), removed when this host's
   * activation into the live document commits, once the prepared sheet is installed.
   */
  readonly replacesStylesheet?: Element;
}

export interface ProjectDocumentHost {
  /** The ordinary project mount in the shell document. */
  readonly host: Element;
  /** The project CSS and portal root: the normal document. */
  readonly root: Document;
  /** The runtime mount. It is the host element, not a nested containment root. */
  readonly mount: Element;
  /** Style revision installed here, or `undefined` when none was supplied. */
  readonly styleId: StyleRevisionId | undefined;
  /** The stylesheet this mount has installed on the document, or `undefined` while it has none. */
  readonly sheet: ProjectStyleSheetLike | undefined;
  /** True when an earlier application mount in the same container was replaced. */
  readonly replacedExisting: boolean;
  /** Remove this owned mount and its document-installed stylesheet. */
  dispose(): void;
}

export type ProjectDocumentHostResult =
  | {
      readonly ok: true;
      readonly host: ProjectDocumentHost;
    }
  | { readonly ok: false; readonly diagnostic: ProjectDocumentHostDiagnostic };

export interface ProjectDocumentHostActivation {
  readonly host: ProjectDocumentHost;
  /** Finalize ownership only after the client owner and exact head commit. */
  commit(): ProjectDocumentHostResult;
  /** Restore the exact predecessor mount and document stylesheet. */
  rollback(): ProjectDocumentHostResult;
}

export type ProjectDocumentHostActivationResult =
  | { readonly ok: true; readonly activation: ProjectDocumentHostActivation }
  | { readonly ok: false; readonly diagnostic: ProjectDocumentHostDiagnostic };

export type ProjectDocumentStyleActivationResult =
  | { readonly ok: true; readonly activation: ProjectDocumentHostActivation }
  | {
      readonly ok: false;
      readonly diagnostic: ProjectDocumentHostDiagnostic;
      readonly predecessorIntact: boolean;
    };

interface HostRecord {
  readonly document: Document;
  style: PreparedProjectStyle | undefined;
  readonly resolveSheetsHost: (document: Document) => AdoptedSheetsHost | undefined;
  sheetHost: AdoptedSheetsHost | undefined;
  sheetInstalled: boolean;
  unsettledSheet: ProjectStyleSheetLike | undefined;
  replacedExisting: boolean;
  /**
   * An adopted server-rendered mount: it is already in its container, so activation
   * neither moves it nor removes it on rollback.
   */
  readonly adopted: boolean;
  /** The document's release stylesheet link; the live activation's commit removes it. */
  replacesStylesheet: Element | undefined;
}

const hostRecords = new WeakMap<Element, HostRecord>();

function ownedDirectHosts(container: Element, exclude?: Element): readonly Element[] {
  return [...container.children].filter(
    (candidate) =>
      candidate !== exclude &&
      candidate.hasAttribute(APP_HOST_ATTRIBUTE) &&
      hostRecords.has(candidate),
  );
}

/** Begin a reversible stylesheet-only update for an in-place client patch. */
export function beginProjectDocumentStyleActivation(
  host: ProjectDocumentHost,
  style: PreparedProjectStyle,
): ProjectDocumentStyleActivationResult {
  const record = hostRecords.get(host.host);
  if (record === undefined) {
    return {
      ok: false,
      predecessorIntact: false,
      diagnostic: diagnostic("the live mount has no owned host record"),
    };
  }
  let sheetHost: AdoptedSheetsHost | undefined;
  let previousSheets: readonly ProjectStyleSheetLike[] | undefined;
  let sheetsChanged = false;
  let writeAttempted = false;
  try {
    sheetHost = record.resolveSheetsHost(record.document);
    if (sheetHost === undefined) {
      return {
        ok: false,
        predecessorIntact: true,
        diagnostic: diagnostic("the document exposes no adoptedStyleSheets array"),
      };
    }
    // A snapshot, not the live array: Chrome's `document.adoptedStyleSheets` is one observable
    // array whose contents the assignment below replaces, so a held reference cannot restore.
    previousSheets = Array.from(sheetHost.adoptedStyleSheets);
    const priorSheet = record.sheetInstalled ? record.style?.sheet : undefined;
    const nextSheets = [
      ...previousSheets.filter((sheet) => sheet !== priorSheet && sheet !== style.sheet),
      style.sheet,
    ];
    sheetsChanged = !sameSheetList(previousSheets, nextSheets);
    // A style whose sheet is the installed one changes no sheet: nothing is written, so the
    // document does not match its elements against the same rules again.
    if (sheetsChanged) {
      writeAttempted = true;
      sheetHost.adoptedStyleSheets = nextSheets;
    }
  } catch (error) {
    const predecessorIntact =
      !writeAttempted ||
      (sheetHost !== undefined &&
        previousSheets !== undefined &&
        restoreSheets(sheetHost, previousSheets));
    if (!predecessorIntact && sheetHost !== undefined) {
      record.sheetHost = sheetHost;
      record.unsettledSheet = style.sheet;
    }
    return {
      ok: false,
      predecessorIntact,
      diagnostic: diagnostic(
        predecessorIntact
          ? `installing the prepared document stylesheet failed: ${thrownDetail(error)}`
          : "installing the prepared document stylesheet failed and its predecessor could not be restored",
      ),
    };
  }
  if (sheetsChanged) followProjectColorMode(record.document);

  let state: "open" | "committed" | "rolled-back" = "open";
  const activation: ProjectDocumentHostActivation = Object.freeze({
    host,
    commit(): ProjectDocumentHostResult {
      if (state !== "open") {
        return state === "committed"
          ? { ok: true, host }
          : {
              ok: false,
              diagnostic: diagnostic("the stylesheet activation was already rolled back"),
            };
      }
      state = "committed";
      record.style = style;
      record.sheetHost = sheetHost;
      record.sheetInstalled = true;
      return { ok: true, host };
    },
    rollback(): ProjectDocumentHostResult {
      if (state !== "open") {
        return state === "rolled-back"
          ? { ok: true, host }
          : {
              ok: false,
              diagnostic: diagnostic("the committed stylesheet activation cannot roll back"),
            };
      }
      if (sheetsChanged) {
        if (!restoreSheets(sheetHost!, previousSheets!)) {
          record.sheetHost = sheetHost;
          record.unsettledSheet = style.sheet;
          return {
            ok: false,
            diagnostic: diagnostic("rolling back the document stylesheet failed"),
          };
        }
        followProjectColorMode(record.document);
      }
      state = "rolled-back";
      return { ok: true, host };
    },
  });
  return { ok: true, activation };
}

function diagnostic(detail: string): ProjectDocumentHostDiagnostic {
  return {
    code: "KST_STYLE_ACTIVATION_FAILED",
    fault: "system",
    reason: "cssom-apply-failure",
    message: `project document host could not be established: ${detail}`,
  };
}

function sameSheetList(
  a: readonly ProjectStyleSheetLike[],
  b: readonly ProjectStyleSheetLike[],
): boolean {
  return a.length === b.length && a.every((sheet, index) => sheet === b[index]);
}

/** Documents with a color mode read scheduled for their next frame. */
const colorModeFrames = new WeakSet<Document>();

/**
 * The installed sheets changed: reapply the app's color mode, which reads the project default
 * they declare, once, in the next frame's animation callbacks. Those run after every DOM change of
 * the tasks before them and ahead of that frame's own style pass and paint, so the read costs no
 * second style recalculation and the first paint of the new sheets already carries the mode. A
 * view without frames (a test double) reads now. It changes no activation outcome.
 */
function followProjectColorMode(document: Document): void {
  if (colorModeFrames.has(document)) return;
  const apply = (): void => {
    colorModeFrames.delete(document);
    try {
      applyColorMode(document);
    } catch {
      // A document without computed style keeps its mode.
    }
  };
  const view = document.defaultView;
  if (typeof view?.requestAnimationFrame !== "function") {
    apply();
    return;
  }
  colorModeFrames.add(document);
  view.requestAnimationFrame(apply);
}

/** The message off an arbitrary thrown value, which need not be an `Error`. */
function thrownDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isInstalledIn(host: Element, container: Element): boolean {
  try {
    return host.parentNode === container;
  } catch {
    return false;
  }
}

function isInDocument(container: Element, document: Document): boolean {
  try {
    return container.getRootNode() === document;
  } catch {
    return false;
  }
}

/** Restore the exact adopted-sheet array and report the physical result. */
function restoreSheets(
  host: AdoptedSheetsHost,
  previous: readonly ProjectStyleSheetLike[],
): boolean {
  try {
    host.adoptedStyleSheets = previous;
  } catch {
    // Inspect below because an injected setter may mutate before throwing.
  }
  try {
    const current = host.adoptedStyleSheets;
    return (
      current.length === previous.length &&
      current.every((sheet, index) => sheet === previous[index])
    );
  } catch {
    return false;
  }
}

/**
 * Undo the accepted-host prefix already removed by a failed synchronous sweep.
 * Restoration precedes candidate rollback, so the live aggregate never crosses
 * through zero accepted mounts.
 */
type ElementPlacement = Readonly<{
  element: Element;
  parent: ParentNode | null;
  nextSibling: ChildNode | null;
}>;

function placementOf(element: Element): ElementPlacement {
  return Object.freeze({
    element,
    parent: element.parentNode,
    nextSibling: element.nextSibling,
  });
}

function restoreAcceptedHosts(
  container: Element,
  removed: readonly ElementPlacement[],
  temporaryTail?: Element,
): boolean {
  for (const previous of [...removed].reverse()) {
    try {
      if (!isInstalledIn(previous.element, container)) {
        const before =
          previous.nextSibling?.parentNode === container
            ? previous.nextSibling
            : temporaryTail?.parentNode === container
              ? temporaryTail
              : null;
        container.insertBefore(previous.element, before);
      }
    } catch {
      // Best effort under a doubly-refusing injected DOM.
    }
  }
  return removed.every(
    (previous) =>
      isInstalledIn(previous.element, container) &&
      (previous.element.nextSibling === previous.nextSibling ||
        (previous.nextSibling === null && previous.element.nextSibling === temporaryTail)),
  );
}

function placementsAreExact(placements: readonly ElementPlacement[]): boolean {
  return placements.every(
    (placement) =>
      placement.element.parentNode === placement.parent &&
      placement.element.nextSibling === placement.nextSibling,
  );
}

/** Return a candidate to its preparation owner after a failed commit. */
function rollbackInstalledHost(
  host: Element,
  container: Element,
  priorPlacement: ElementPlacement,
): boolean {
  try {
    if (priorPlacement.parent === null) host.remove();
    else {
      const before =
        priorPlacement.nextSibling?.parentNode === priorPlacement.parent
          ? priorPlacement.nextSibling
          : null;
      priorPlacement.parent.insertBefore(host, before);
    }
  } catch {
    // Inspect the actual aggregate below: DOM hooks may mutate then throw.
  }
  return (
    !isInstalledIn(host, container) &&
    host.parentNode === priorPlacement.parent &&
    host.nextSibling === priorPlacement.nextSibling
  );
}

function defaultAdoptedSheetsHost(document: Document): AdoptedSheetsHost | undefined {
  try {
    const candidate = document as unknown as { adoptedStyleSheets?: unknown };
    if (!Array.isArray(candidate.adoptedStyleSheets)) return undefined;
    return candidate as AdoptedSheetsHost;
  } catch {
    return undefined;
  }
}

/** Begin the reversible mount + document-stylesheet transaction. */
export function beginPreparedProjectDocumentHostActivation(
  prepared: ProjectDocumentHost,
  container: Element,
): ProjectDocumentHostActivationResult {
  const preparedRecord = hostRecords.get(prepared.host);
  if (preparedRecord === undefined) {
    return {
      ok: false,
      diagnostic: diagnostic("the prepared mount has no owned host record"),
    };
  }

  let existing: readonly Element[];
  let preparationPlacement: ElementPlacement;
  let existingPlacements: readonly ElementPlacement[];
  try {
    preparationPlacement = placementOf(prepared.host);
    existing = ownedDirectHosts(container, prepared.host);
    existingPlacements = existing.map(placementOf);
  } catch (error) {
    return {
      ok: false,
      diagnostic: diagnostic(`enumerating the accepted mount failed: ${thrownDetail(error)}`),
    };
  }

  const liveDocumentTarget = isInDocument(container, preparedRecord.document);
  const predecessorRecords = existing
    .map((element) => hostRecords.get(element))
    .filter((record): record is HostRecord => record !== undefined);
  const predecessorInstalled = predecessorRecords.map((record) =>
    Object.freeze({ record, sheetInstalled: record.sheetInstalled }),
  );
  const previousReplacedExisting = preparedRecord.replacedExisting;
  const predecessorSheets = new Set(
    predecessorRecords
      .filter((record) => record.sheetInstalled && record.style !== undefined)
      .map((record) => record.style!.sheet),
  );
  let sheetHost: AdoptedSheetsHost | undefined;
  let previousSheets: readonly ProjectStyleSheetLike[] | undefined;
  let nextSheets: readonly ProjectStyleSheetLike[] | undefined;

  if (liveDocumentTarget && (preparedRecord.style !== undefined || predecessorSheets.size > 0)) {
    try {
      sheetHost = preparedRecord.resolveSheetsHost(preparedRecord.document);
      if (sheetHost === undefined) {
        return {
          ok: false,
          diagnostic: diagnostic("the document exposes no adoptedStyleSheets array"),
        };
      }
      previousSheets = Array.from(sheetHost.adoptedStyleSheets);
      const retained = previousSheets.filter(
        (sheet) => !predecessorSheets.has(sheet) && sheet !== preparedRecord.style?.sheet,
      );
      nextSheets =
        preparedRecord.style === undefined ? retained : [...retained, preparedRecord.style.sheet];
    } catch (error) {
      return {
        ok: false,
        diagnostic: diagnostic(
          `resolving the document stylesheet host failed: ${thrownDetail(error)}`,
        ),
      };
    }
  }

  // An adopted mount already sits in the container: moving it would detach the server nodes.
  const adoptedInPlace = preparedRecord.adopted && isInstalledIn(prepared.host, container);
  if (preparedRecord.adopted && !adoptedInPlace) {
    return {
      ok: false,
      diagnostic: diagnostic("the adopted server-rendered mount is not in its container"),
    };
  }
  try {
    if (!adoptedInPlace) container.append(prepared.host);
  } catch (error) {
    const refusal = diagnostic(`installing the prepared mount failed: ${thrownDetail(error)}`);
    if (isInstalledIn(prepared.host, container)) {
      rollbackInstalledHost(prepared.host, container, preparationPlacement);
    }
    return { ok: false, diagnostic: refusal };
  }

  /** Return the candidate to its preparation owner; an adopted mount never moved. */
  const returnCandidate = (): boolean =>
    adoptedInPlace
      ? isInstalledIn(prepared.host, container)
      : rollbackInstalledHost(prepared.host, container, preparationPlacement);

  if (sheetHost !== undefined && previousSheets !== undefined && nextSheets !== undefined) {
    try {
      sheetHost.adoptedStyleSheets = nextSheets;
    } catch (error) {
      const refusal = diagnostic(
        `installing the prepared document stylesheet failed: ${thrownDetail(error)}`,
      );
      const sheetsRestored = restoreSheets(sheetHost, previousSheets);
      const hostRestored = sheetsRestored ? returnCandidate() : false;
      if (sheetsRestored && hostRestored) {
        return { ok: false, diagnostic: refusal };
      }
      preparedRecord.sheetHost = sheetHost;
      return { ok: false, diagnostic: refusal };
    }
  }

  const removed: ElementPlacement[] = [];
  for (const previous of existingPlacements) {
    try {
      previous.element.remove();
      removed.push(previous);
    } catch (error) {
      const refusal = diagnostic(`removing the accepted mount failed: ${thrownDetail(error)}`);
      const acceptedRestored = restoreAcceptedHosts(
        container,
        [...removed, previous],
        prepared.host,
      );
      const sheetsRestored = !acceptedRestored
        ? false
        : sheetHost === undefined || previousSheets === undefined
          ? true
          : restoreSheets(sheetHost, previousSheets);
      const candidateRestored = acceptedRestored && sheetsRestored ? returnCandidate() : false;
      if (
        acceptedRestored &&
        sheetsRestored &&
        candidateRestored &&
        placementsAreExact([...removed, previous])
      ) {
        return { ok: false, diagnostic: refusal };
      }
      return { ok: false, diagnostic: refusal };
    }
  }

  const sheetsChanged =
    previousSheets !== undefined &&
    nextSheets !== undefined &&
    !sameSheetList(previousSheets, nextSheets);
  if (sheetsChanged) followProjectColorMode(preparedRecord.document);

  let state: "open" | "committed" | "rolled-back" = "open";
  preparedRecord.replacedExisting = existing.length > 0;
  const activation: ProjectDocumentHostActivation = Object.freeze({
    host: prepared,
    commit(): ProjectDocumentHostResult {
      if (state !== "open") {
        return state === "committed"
          ? { ok: true, host: prepared }
          : {
              ok: false,
              diagnostic: diagnostic("the document-host activation was already rolled back"),
            };
      }
      // The prepared sheet is installed; only now may the document's release link go, so the
      // mount is never unstyled. A link that cannot be removed would later shadow a successor's
      // sheet, so the commit refuses instead. An off-document activation installs no sheet.
      const replaced = preparedRecord.replacesStylesheet;
      if (replaced !== undefined && liveDocumentTarget) {
        try {
          replaced.remove();
        } catch (error) {
          return {
            ok: false,
            diagnostic: diagnostic(
              `removing the document's release stylesheet failed: ${thrownDetail(error)}`,
            ),
          };
        }
        if (replaced.isConnected) {
          return {
            ok: false,
            diagnostic: diagnostic("the document's release stylesheet stayed connected"),
          };
        }
        preparedRecord.replacesStylesheet = undefined;
      }
      state = "committed";
      preparedRecord.sheetHost = sheetHost;
      preparedRecord.sheetInstalled = sheetHost !== undefined && preparedRecord.style !== undefined;
      for (const record of predecessorRecords) record.sheetInstalled = false;
      return { ok: true, host: prepared };
    },
    rollback(): ProjectDocumentHostResult {
      if (state !== "open") {
        return state === "rolled-back"
          ? { ok: true, host: prepared }
          : {
              ok: false,
              diagnostic: diagnostic("the committed document-host activation cannot roll back"),
            };
      }
      const hostsRestored = restoreAcceptedHosts(container, existingPlacements, prepared.host);
      const sheetsRestored =
        sheetHost === undefined || previousSheets === undefined
          ? true
          : restoreSheets(sheetHost, previousSheets);
      const candidateRestored = hostsRestored && sheetsRestored ? returnCandidate() : false;
      if (
        !hostsRestored ||
        !sheetsRestored ||
        !candidateRestored ||
        !placementsAreExact(existingPlacements)
      ) {
        return {
          ok: false,
          diagnostic: diagnostic("rolling back the document-host activation failed"),
        };
      }
      if (sheetsChanged) followProjectColorMode(preparedRecord.document);
      state = "rolled-back";
      preparedRecord.sheetHost = undefined;
      preparedRecord.sheetInstalled = false;
      preparedRecord.replacedExisting = previousReplacedExisting;
      for (const predecessor of predecessorInstalled) {
        predecessor.record.sheetInstalled = predecessor.sheetInstalled;
      }
      return { ok: true, host: prepared };
    },
  });
  return { ok: true, activation };
}

/** Immediate convenience used by direct host callers and tests. */
export function activatePreparedProjectDocumentHost(
  prepared: ProjectDocumentHost,
  container: Element,
): ProjectDocumentHostResult {
  const begun = beginPreparedProjectDocumentHostActivation(prepared, container);
  if (!begun.ok) return begun;
  return begun.activation.commit();
}

/**
 * Build one ordinary project mount off-container, then activate it through the
 * same transaction used for replacements. The mount carries both marker
 * attributes; there is no nested host, ShadowRoot, iframe or portal target.
 */
export function projectDocumentHost(
  options: ProjectDocumentHostOptions,
): ProjectDocumentHostResult {
  const { document: documentImpl, container, style } = options;
  let existing: readonly Element[];
  let mount: Element;
  try {
    existing = ownedDirectHosts(container);
    mount = documentImpl.createElement("div");
    mount.setAttribute(APP_HOST_ATTRIBUTE, "");
    mount.setAttribute(APP_MOUNT_ATTRIBUTE, "");
  } catch (error) {
    return {
      ok: false,
      diagnostic: diagnostic(`building the document mount failed: ${thrownDetail(error)}`),
    };
  }

  const record: HostRecord = {
    document: documentImpl,
    style,
    resolveSheetsHost: options.adoptedSheetsHost ?? defaultAdoptedSheetsHost,
    sheetHost: undefined,
    sheetInstalled: false,
    unsettledSheet: undefined,
    replacedExisting: existing.length > 0,
    adopted: false,
    replacesStylesheet: options.replacesStylesheet,
  };
  hostRecords.set(mount, record);
  return activatePreparedProjectDocumentHost(ownedHost(mount, documentImpl, record), container);
}

/**
 * Adopt the server-rendered mount of an SSR document instead of building a new one.
 * The element must be an unowned direct child of `container` carrying both marker attributes. The
 * host is returned prepared, not activated: the release transaction activates it (installing the
 * prepared sheet, then removing `replacesStylesheet`) only after the client owner hydrated it.
 */
export function adoptProjectDocumentHost(
  options: ProjectDocumentHostOptions & { readonly element: Element },
): ProjectDocumentHostResult {
  const { document: documentImpl, container, element, style } = options;
  try {
    if (
      element.ownerDocument !== documentImpl ||
      !isInstalledIn(element, container) ||
      !element.hasAttribute(APP_HOST_ATTRIBUTE) ||
      !element.hasAttribute(APP_MOUNT_ATTRIBUTE) ||
      hostRecords.has(element)
    ) {
      return {
        ok: false,
        diagnostic: diagnostic(
          "the server-rendered mount is not an unowned marked child of its container",
        ),
      };
    }
  } catch (error) {
    return {
      ok: false,
      diagnostic: diagnostic(`inspecting the server-rendered mount failed: ${thrownDetail(error)}`),
    };
  }
  const record: HostRecord = {
    document: documentImpl,
    style,
    resolveSheetsHost: options.adoptedSheetsHost ?? defaultAdoptedSheetsHost,
    sheetHost: undefined,
    sheetInstalled: false,
    unsettledSheet: undefined,
    replacedExisting: false,
    adopted: true,
    replacesStylesheet: options.replacesStylesheet,
  };
  hostRecords.set(element, record);
  return { ok: true, host: ownedHost(element, documentImpl, record) };
}

function ownedHost(
  mount: Element,
  documentImpl: Document,
  record: HostRecord,
): ProjectDocumentHost {
  let hostRemoved = false;
  const acceptedHost: ProjectDocumentHost = {
    host: mount,
    root: documentImpl,
    mount,
    get styleId() {
      return record.style?.styleId;
    },
    get sheet() {
      return record.sheetInstalled ? record.style?.sheet : undefined;
    },
    get replacedExisting() {
      return record.replacedExisting;
    },
    dispose(): void {
      if (hostRemoved && !record.sheetInstalled && record.unsettledSheet === undefined) return;
      let failure: { readonly error: unknown } | undefined;
      if (
        (record.sheetInstalled || record.unsettledSheet !== undefined) &&
        record.sheetHost !== undefined
      ) {
        try {
          record.sheetHost.adoptedStyleSheets = record.sheetHost.adoptedStyleSheets.filter(
            (sheet) => sheet !== record.style?.sheet && sheet !== record.unsettledSheet,
          );
          record.sheetInstalled = false;
          record.unsettledSheet = undefined;
        } catch (error) {
          failure = { error };
        }
      }
      if (!hostRemoved) {
        try {
          mount.remove();
          hostRemoved = true;
        } catch (error) {
          failure ??= { error };
        }
      }
      // A mount that never committed live still owns the document's release stylesheet link.
      if (record.replacesStylesheet !== undefined) {
        try {
          record.replacesStylesheet.remove();
          record.replacesStylesheet = undefined;
        } catch (error) {
          failure ??= { error };
        }
      }
      if (failure !== undefined) throw failure.error;
    },
  };
  return acceptedHost;
}
