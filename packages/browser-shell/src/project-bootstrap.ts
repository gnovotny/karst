/**
 * Browser half of `UiDelivery.acceptBootstrap` (`docs/specs/client-delivery.md#server-rendering`).
 *
 * The host streams the document: the shell module (`<script type="module" async>` in `<head>`) may run
 * while the server is still sending fragments, so acceptance has two phases. Both only classify
 * records the page already holds; neither contacts the gateway.
 *
 * 1. Shell, before any revision fetch or authored import (`awaitShellParsed`, then
 *    `readProjectBootstrapShell` + `acceptBootstrapShell`): the bootstrap JSON with its optional
 *    exact `selection`, the server-rendered root and its stylesheet link.
 *     - `hydrating`: the grant binds this document; the root may be hydrated once, now.
 *     - `rejected`: the grant is malformed, names another document, or disagrees with the
 *       document's route or stylesheet. The server nodes are removed and the page starts
 *       client-side (KST_SSR_DOCUMENT_NOT_ACCEPTED).
 * 2. Terminal, once parsing finished (`installTerminalGuard`): the terminal witness or the
 *    refusal record, which the server writes last.
 *     - `accepted` (`complete`, or `deadline` when the render was abandoned after the shell): installation, the feed and recovery
 *       reports may proceed.
 *     - `refused` or `incomplete` (no witness, an unbound one, or fragments the witness
 *       claims but the document never settled): every still-pending streamed section is HELD
 *       (kernel `_$HY.fr.hold`), never rendered in the browser; already hydrated UI stays live.
 */
import {
  grantDigest,
  ownBootstrapRefusalRecordV1,
  ownBootstrapShellGrantV1,
  ownBootstrapTerminalWitnessV1,
  ownProjectBrowserBootstrapV1,
  type BootstrapRefusalRecordV1,
  type BootstrapShellGrantV1,
  type BootstrapTerminalWitnessV1,
  type ProjectBrowserBootstrapV1,
} from "./project-bootstrap-protocol";
import {
  NATIVE_ROUTER_LEAVE_HOOK_KEY,
  type ClientRevisionBootDiagnostic,
  type NativeRouterLeaveHook,
} from "@karst/atlas";
import type { ProjectBrowserTransport } from "./project-browser-transport";
import type { ProjectBrowserPublicEnvironmentV1 } from "./project-browser-protocol";
import { PUBLIC_ENVIRONMENT_GLOBAL } from "@karst/nf-core/public-environment";
import { isBrowserHostPath } from "@karst/os/browser-layout";

/**
 * Document positions the gateway writes (`ProjectShellAssets.document`). The bootstrap carrier
 * sits in `<head>`, before any authored markup is parsed at all, so authored `innerHTML` (raw
 * `<textarea>`, `<!--`, `<plaintext>` or `<script>` text, whose HTML tokenizer states swallow
 * everything that follows, including sibling `<script>` tags) can never shadow it — `<head>` is
 * closed before the mount's authored content is reached. Server-rendered markup sits inside the
 * mount and precedes the body-level carriers (the terminal witness and an optional refusal,
 * streamed last), so each of those is only the LAST body-level script of its kind after
 * the mount; the root is only a direct child of the mount, and the SSR stylesheet only a head
 * link. If authored markup does swallow a body-level carrier, the witness selector finds nothing
 * and the terminal is classified `incomplete` (never `accepted`) instead of silently succeeding.
 *
 * The gateway ends the first body write with an inert `<template data-shell-end>` right
 * after the mount's `</div>`: once it is parsed, the whole server-rendered root is.
 */
// The Helm chrome adopts the parsed mount into catalog panels without replacing its DOM or inert fence.
const APPLICATION_BODY_CHILD = "body > :is(div[data-project-application], [data-project-layout])";
export const PROJECT_APPLICATION_MOUNT_SELECTOR =
  ":is(body > div[data-project-application], " +
  "body > [data-project-layout] > [data-helm-layout] > [data-application-pane] > div[data-project-application])";
export const PROJECT_SHELL_END_SELECTOR = `${APPLICATION_BODY_CHILD} ~ template[data-shell-end]`;
const CARRIER_PREFIX = `${APPLICATION_BODY_CHILD} ~ script[type='application/json']`;
export const PROJECT_BOOTSTRAP_SELECTOR =
  "head > script[type='application/json'][data-project-bootstrap]";
const PROJECT_BOOTSTRAP_WITNESS_SELECTOR = `${CARRIER_PREFIX}[data-bootstrap-witness]`;
const PROJECT_BOOTSTRAP_REFUSAL_SELECTOR = `${CARRIER_PREFIX}[data-bootstrap-refusal]`;
const PROJECT_SSR_ROOT_SELECTOR = `${PROJECT_APPLICATION_MOUNT_SELECTOR} > [data-ssr-root]`;
export const PROJECT_RELEASE_STYLESHEET_SELECTOR =
  "head > link[rel='stylesheet'][data-release-stylesheet]";

function lastOf<E extends Element>(document: Document, selector: string): E | null {
  const all = document.querySelectorAll<E>(selector);
  return all.length === 0 ? null : all.item(all.length - 1);
}

/** A JSON carrier: absent, present but unparsable, or its parsed value (not yet owned). */
type BootstrapCarrier =
  | { readonly kind: "absent" }
  | { readonly kind: "unparsable" }
  | { readonly kind: "present"; readonly value: unknown };

/**
 * Resolves once the server-rendered root is completely parsed: the shell-end marker exists, or the
 * parser finished. The async shell module can otherwise run while the root is still arriving.
 */
export function awaitShellParsed(document: Document): Promise<void> {
  const parsed = (): boolean =>
    document.readyState !== "loading" ||
    document.querySelector(PROJECT_SHELL_END_SELECTOR) !== null;
  if (parsed()) return Promise.resolve();
  const View = document.defaultView?.MutationObserver;
  return new Promise((resolve) => {
    const done = (): void => {
      if (!parsed()) return;
      observer?.disconnect();
      document.removeEventListener("readystatechange", done);
      resolve();
    };
    const observer = View === undefined ? undefined : new View(done);
    observer?.observe(document, { childList: true, subtree: true });
    document.addEventListener("readystatechange", done);
  });
}

/** Everything the shell phase reads, taken off the document in one pass. */
export interface ParsedProjectBootstrapShell {
  /** The owned bootstrap. A malformed `selection` is dropped here and kept in `rawSelection`. */
  readonly bootstrap: ProjectBrowserBootstrapV1;
  /** The raw selection when it did not own; `acceptBootstrapShell` rejects it. */
  readonly rawSelection?: unknown;
  readonly ssrRoot: HTMLElement | null;
  readonly releaseStylesheet: HTMLLinkElement | null;
  /** The document URL the grant must name. */
  readonly location: Readonly<{ pathname: string; search: string }>;
}

/** The terminal carriers, read once parsing finished. */
export interface ParsedProjectBootstrapTerminal {
  readonly witness: BootstrapCarrier;
  readonly refusal: BootstrapCarrier;
}

function carrier(element: Element | null): BootstrapCarrier {
  if (element === null) return Object.freeze({ kind: "absent" });
  try {
    return Object.freeze({
      kind: "present",
      value: JSON.parse(element.textContent ?? "") as unknown,
    });
  } catch {
    return Object.freeze({ kind: "unparsable" });
  }
}

/**
 * The page's `PUBLIC_` environment: the frozen object
 * compiled client code reads as `import.meta.env` (`PUBLIC_ENVIRONMENT_READ`) and the relaxed
 * client interpreter binds at activation, under `PUBLIC_ENVIRONMENT_GLOBAL`.
 */
export interface ProjectPublicEnvironment {
  /**
   * Called before a release's first module import, and for each delivery of the release the page
   * runs, with the values that delivery carried: an object (`{}` for none), `null` when it
   * carried none (the values are unknown), or `undefined` for the document's own issued release,
   * whose values the bootstrap carried (absent there: unknown too). Unknown values are never
   * installed: the result is `"unknown"` and the release must not run. Known values are installed,
   * as a new object only when they differ from the installed ones. The result is `"admitted"`
   * when they equal the installed values, or no release was admitted under those; `"replaced"`
   * when a release was admitted under the values the new object replaced, so running code may
   * hold the old object: the caller makes that code run under the new one, or reloads the
   * document, or calls `restore`.
   */
  admit(
    carried: ProjectBrowserPublicEnvironmentV1 | null | undefined,
  ): "admitted" | "replaced" | "unknown";
  /**
   * Undo the last `"replaced"` admission: install again the object it replaced. For a page that
   * neither followed the new values nor reloaded, whose running code holds that object.
   */
  restore(): void;
}

function samePublicEnvironment(
  left: ProjectBrowserPublicEnvironmentV1,
  right: ProjectBrowserPublicEnvironmentV1,
): boolean {
  const names = Object.keys(left);
  return (
    names.length === Object.keys(right).length &&
    names.every((name) => Object.hasOwn(right, name) && right[name] === left[name])
  );
}

/**
 * Install the document's environment when the bootstrap carries it, and return the page's
 * admission of each release's own. A bootstrap without it (a document served before a release
 * was active, or while the selected record's host child was gone) installs nothing.
 */
export function installPublicEnvironment(
  view: object,
  bootstrap: ProjectBrowserBootstrapV1,
): ProjectPublicEnvironment {
  const define = (value: ProjectBrowserPublicEnvironmentV1): void => {
    Object.defineProperty(view, PUBLIC_ENVIRONMENT_GLOBAL, { value, configurable: true });
  };
  let installed = bootstrap.publicEnvironment;
  /** A release was admitted under `installed`. */
  let ran = false;
  /** The object the last `"replaced"` admission replaced. */
  let replaced: ProjectBrowserPublicEnvironmentV1 | undefined;
  if (installed !== undefined) define(installed);
  return Object.freeze({
    admit(carried: ProjectBrowserPublicEnvironmentV1 | null | undefined) {
      const values = carried === undefined ? bootstrap.publicEnvironment : (carried ?? undefined);
      if (values === undefined) return "unknown";
      replaced = undefined;
      if (installed !== undefined && samePublicEnvironment(values, installed)) {
        ran = true;
        return "admitted";
      }
      if (ran) replaced = installed;
      installed = values;
      define(installed);
      if (replaced !== undefined) return "replaced";
      ran = true;
      return "admitted";
    },
    restore() {
      if (replaced === undefined) return;
      installed = replaced;
      replaced = undefined;
      define(installed);
    },
  });
}

/**
 * Read and remove the bootstrap carrier (data, never re-read), and locate the SSR root and
 * stylesheet. Throws only when the bootstrap itself is missing or invalid: without it the page has
 * no transport, so there is nothing to fall back to.
 */
export function readProjectBootstrapShell(document: Document): ParsedProjectBootstrapShell {
  const bootstrapElement = lastOf<HTMLScriptElement>(document, PROJECT_BOOTSTRAP_SELECTOR);
  if (bootstrapElement === null || bootstrapElement.textContent === null) {
    throw new TypeError("project browser bootstrap is missing");
  }
  const raw = JSON.parse(bootstrapElement.textContent) as unknown;
  bootstrapElement.remove();
  let bootstrap: ProjectBrowserBootstrapV1;
  let rawSelection: unknown;
  let selectionRejected = false;
  try {
    bootstrap = ownProjectBrowserBootstrapV1(raw);
  } catch (error) {
    // The bootstrap without its selection may still own: then only the selection is rejected and
    // the page can start ordinarily. Otherwise the bootstrap itself is invalid.
    if (raw === null || typeof raw !== "object" || !Object.hasOwn(raw, "selection")) throw error;
    const { selection, ...rest } = raw as Record<string, unknown>;
    bootstrap = ownProjectBrowserBootstrapV1(rest);
    rawSelection = selection;
    selectionRejected = true;
  }
  const view = document.defaultView;
  return Object.freeze({
    bootstrap,
    ...(selectionRejected ? { rawSelection } : {}),
    ssrRoot: document.querySelector<HTMLElement>(PROJECT_SSR_ROOT_SELECTOR),
    releaseStylesheet: document.querySelector<HTMLLinkElement>(PROJECT_RELEASE_STYLESHEET_SELECTOR),
    location: Object.freeze({
      pathname: view?.location.pathname ?? "/",
      search: view?.location.search ?? "",
    }),
  });
}

/** Read and remove the terminal carriers: the last witness and refusal record after the mount. */
export function readProjectBootstrapTerminal(document: Document): ParsedProjectBootstrapTerminal {
  const witnessElement = lastOf(document, PROJECT_BOOTSTRAP_WITNESS_SELECTOR);
  const refusalElement = lastOf(document, PROJECT_BOOTSTRAP_REFUSAL_SELECTOR);
  const witness = carrier(witnessElement);
  const refusal = carrier(refusalElement);
  witnessElement?.remove();
  refusalElement?.remove();
  return Object.freeze({ witness, refusal });
}

function linkPath(link: HTMLLinkElement, origin: string): string | undefined {
  try {
    const url = new URL(link.getAttribute("href") ?? "", origin);
    return url.origin === origin && url.search === "" && url.hash === "" ? url.pathname : undefined;
  } catch {
    return undefined;
  }
}

export type BootstrapShellOutcome =
  | Readonly<{ kind: "hydrating"; grant: BootstrapShellGrantV1 }>
  | Readonly<{
      kind: "rejected";
      reason: "grant-malformed" | "grant-foreign" | "release-mismatch";
    }>;

/**
 * Classify an SSR document's shell before anything is fetched or imported. `undefined` when the
 * document carries no SSR selection (an ordinary, `csr-exact` or failure document).
 */
export function acceptBootstrapShell(
  parsed: ParsedProjectBootstrapShell,
): BootstrapShellOutcome | undefined {
  const rawKind = (parsed.rawSelection as { readonly kind?: unknown } | null | undefined)?.kind;
  if (parsed.rawSelection !== undefined) {
    if (rawKind !== "ssr") {
      // A malformed non-SSR selection has no grant to hydrate under; it is still not accepted.
      return Object.freeze({ kind: "rejected", reason: "grant-malformed" });
    }
    const rawGrant = (parsed.rawSelection as { readonly grant?: unknown }).grant;
    let grant: BootstrapShellGrantV1;
    try {
      grant = ownBootstrapShellGrantV1(rawGrant);
    } catch {
      return Object.freeze({ kind: "rejected", reason: "grant-malformed" });
    }
    // The grant owns alone, so the selection failed on its client binding.
    return grant.browserClientId === parsed.bootstrap.browserClientId
      ? Object.freeze({ kind: "rejected", reason: "grant-malformed" })
      : Object.freeze({ kind: "rejected", reason: "grant-foreign" });
  }
  const selection = parsed.bootstrap.selection;
  if (selection?.kind !== "ssr") return undefined;
  const grant = selection.grant;
  if (
    grant.route.pathname !== parsed.location.pathname ||
    grant.route.search !== parsed.location.search
  ) {
    return Object.freeze({ kind: "rejected", reason: "grant-foreign" });
  }
  if (parsed.ssrRoot === null || parsed.releaseStylesheet === null) {
    return Object.freeze({ kind: "rejected", reason: "grant-malformed" });
  }
  if (
    linkPath(parsed.releaseStylesheet, parsed.bootstrap.browserOrigin) !==
    grant.release.stylesheet.path
  ) {
    return Object.freeze({ kind: "rejected", reason: "release-mismatch" });
  }
  return Object.freeze({ kind: "hydrating", grant });
}

export type IncompleteBootstrapReason =
  | "witness-missing"
  | "witness-invalid"
  | "fragments-unsettled";

export type BootstrapTerminalOutcome =
  | Readonly<{
      kind: "accepted";
      grant: BootstrapShellGrantV1;
      witness: BootstrapTerminalWitnessV1;
    }>
  | Readonly<{ kind: "refused"; grant: BootstrapShellGrantV1; refusal: BootstrapRefusalRecordV1 }>
  | Readonly<{
      kind: "incomplete";
      grant: BootstrapShellGrantV1;
      reason: IncompleteBootstrapReason;
    }>;

/**
 * Classify the terminal carriers against the accepted grant. `fragments-unsettled` is never
 * returned here; the terminal guard decides it against the fragment records.
 */
export function acceptBootstrapTerminal(
  grant: BootstrapShellGrantV1,
  terminal: ParsedProjectBootstrapTerminal,
): BootstrapTerminalOutcome {
  const digest = grantDigest(grant);
  if (terminal.refusal.kind !== "absent") {
    // A binding refusal record ends the bootstrap unaccepted; an unbound one is no witness.
    if (terminal.refusal.kind === "present") {
      try {
        const refusal = ownBootstrapRefusalRecordV1(terminal.refusal.value);
        if (refusal.attemptId === grant.attemptId && refusal.grantDigest === digest) {
          return Object.freeze({ kind: "refused", grant, refusal });
        }
      } catch {
        /* invalid below */
      }
    }
    return Object.freeze({ kind: "incomplete", grant, reason: "witness-invalid" });
  }
  if (terminal.witness.kind === "absent")
    return Object.freeze({ kind: "incomplete", grant, reason: "witness-missing" });
  if (terminal.witness.kind === "unparsable")
    return Object.freeze({ kind: "incomplete", grant, reason: "witness-invalid" });
  try {
    const witness = ownBootstrapTerminalWitnessV1(terminal.witness.value);
    if (witness.attemptId !== grant.attemptId || witness.grantDigest !== digest) {
      return Object.freeze({ kind: "incomplete", grant, reason: "witness-invalid" });
    }
    return Object.freeze({ kind: "accepted", grant, witness });
  } catch {
    return Object.freeze({ kind: "incomplete", grant, reason: "witness-invalid" });
  }
}

type FragmentLedger = Readonly<{
  r?: Record<string, unknown>;
  fr?: { hold?(id: string): boolean; reject?(id: string): boolean };
}>;

/** Streamed boundary ids whose `<id>_fr` declaration has not settled. */
function unsettledFragments(ledger: FragmentLedger | undefined): string[] {
  const records = ledger?.r;
  if (records === undefined || records === null || typeof records !== "object") return [];
  return Object.keys(records)
    .filter((key) => {
      if (key.length <= 3 || !key.endsWith("_fr")) return false;
      const record = records[key];
      return record !== null && typeof record === "object" && !(record as { s?: unknown }).s;
    })
    .map((key) => key.slice(0, -3));
}

/**
 * The terminal half of an accepted shell. Installed before native `hydrate` runs.
 * It reads the terminal carriers once parsing finished (a capture listener on the window for
 * `DOMContentLoaded`, which runs before Solid's own document listener; at once if parsing already
 * finished) and decides every still-unsettled streamed fragment once the root pass ran:
 *
 * | Terminal | Unsettled fragments |
 * |---|---|
 * | `complete` witness | none expected: any is held and the bootstrap is `fragments-unsettled` |
 * | `deadline` witness | rejected as server-failed fragments (kernel `_$HY.fr.reject`): fresh render at the boundary, recovery reported |
 * | refusal record or no valid witness | held (kernel `_$HY.fr.hold`) |
 *
 * At parse end every still-unsettled declaration is a section the host abandoned: its settle
 * script can no longer arrive. The decision is the first on each declaration, so Solid's own
 * truncation sweep (armed when `hydrate` ran while loading) finds it settled and skips it; the
 * outcome therefore does not depend on whether the root hydrated before or after parsing.
 *
 * `outcome` settles once both the terminal is read and the root pass ran (`rootMounted`), or the
 * caller `abandon`ed hydration.
 */
export interface BootstrapTerminalGuard {
  readonly outcome: Promise<BootstrapTerminalOutcome>;
  /** Call synchronously after native `hydrate` returned (the kernel ledger exists from then on). */
  rootMounted(): void;
  /** The root will not be hydrated: settle on the terminal records alone. */
  abandon(): void;
}

export function installTerminalGuard(
  document: Document,
  grant: BootstrapShellGrantV1,
): BootstrapTerminalGuard {
  const view = document.defaultView as (Window & { _$HY?: FragmentLedger }) | null;
  let decided: BootstrapTerminalOutcome | undefined;
  let mounted = false;
  let abandoned = false;
  let settled = false;
  let settle!: (outcome: BootstrapTerminalOutcome) => void;
  const outcome = new Promise<BootstrapTerminalOutcome>((resolve) => {
    settle = resolve;
  });
  const finish = (): void => {
    if (settled || decided === undefined || (!mounted && !abandoned)) return;
    settled = true;
    let final = decided;
    if (mounted) {
      const ledger = view?._$HY;
      const unsettled = unsettledFragments(ledger);
      // A runtime without the kernel ledger (a mismatched build) still classifies; it must not
      // leave `outcome` pending forever by throwing inside the parse listener.
      if (final.kind === "accepted" && final.witness.outcome === "deadline") {
        for (const id of unsettled) ledger?.fr?.reject?.(id);
      } else if (unsettled.length > 0) {
        for (const id of unsettled) ledger?.fr?.hold?.(id);
        if (final.kind === "accepted")
          final = Object.freeze({ kind: "incomplete", grant, reason: "fragments-unsettled" });
      }
    }
    settle(final);
  };
  const decide = (): void => {
    if (decided !== undefined) return;
    decided = acceptBootstrapTerminal(grant, readProjectBootstrapTerminal(document));
    finish();
  };
  if (document.readyState === "loading" && view !== null) {
    view.addEventListener("DOMContentLoaded", decide, { capture: true, once: true });
  } else {
    decide();
  }
  return Object.freeze({
    outcome,
    rootMounted() {
      if (mounted) return;
      mounted = true;
      finish();
    },
    abandon() {
      abandoned = true;
      finish();
    },
  });
}

/** `@solidjs/router`'s leave guard (`createBeforeLeave()`), as its history's `beforeLeave` slot holds it. */
interface RouterLeaveGuard {
  subscribe(listener: unknown): () => void;
  confirm(to: string | number, options?: { readonly replace?: boolean }): boolean;
}

/**
 * While a bootstrap is not accepted (hydrating, refused or incomplete), Router navigations
 * become document navigations, so a held section is rendered, and refused, by the server again
 * instead of by the browser. The default bootstrap lifetime returns a release that restores the
 * previous behavior after acceptance. The document lifetime keeps the guard installed for the
 * whole page and also reloads after browser-managed route changes. Its optional synchronous
 * navigation callback closes operation admission before an active Frames delivery is awaited.
 *
 * - Router navigations (`navigate()`, a redirect): the Router consults its leave guard before it
 *   writes the location, and renders the target only after that. The shell publishes a leave hook
 *   (`NATIVE_ROUTER_LEAVE_HOOK_KEY`) that the generated Router entry, created while this guard is
 *   installed, passes its config through: the Router gets a browser history whose leave guard
 *   cancels a navigation to another URL and assigns the location instead. After the release it
 *   is the Router's own guard again (authored `useBeforeLeave` listeners subscribe to it
 *   throughout).
 * - Anchor clicks: a capture listener on the window takes every anchor click the Router would
 *   intercept before the Router sees it.
 * - `history.pushState`/`replaceState` to another URL assign the location instead.
 * - In document lifetime, `popstate` and a persisted `pageshow` synchronously fence and hide the
 *   old mount before reloading the already-selected URL.
 *
 * When `streamed(target)` answers true, a link or traversal to that target stays native, and
 * Router's own history writes pass while `passHistoryWrite()` is true. The per-level Router
 * installs its own leave guard, which hands every navigation to the navigation coordinator; the
 * coordinator takes the document path through `assign`/`reload` for a route it cannot stream.
 */
export interface DocumentNavigationGuardOptions {
  /** `host-paths` guards karstbox host destinations while ordinary CSR routes stay native. */
  readonly lifetime?: "bootstrap" | "document" | "host-paths";
  /** karstbox: host namespace navigation always takes the coded document refusal path. */
  readonly hostPaths?: boolean;
  /**
   * Runs synchronously when a controlled route change is intercepted. Close operation admission
   * in its synchronous prefix; a returned promise may drain an active Frames delivery before the
   * document request starts. No callback or an `undefined` result keeps navigation immediate.
   */
  /** Return false after terminal Frame recovery has taken ownership of document navigation. */
  readonly onBeforeNavigation?: () => void | boolean | PromiseLike<void | boolean>;
  /** Terminal recovery for a failed controlled-navigation drain; a failed or absent recovery reloads. */
  readonly onNavigationFailure?: (cause: unknown) => void | PromiseLike<void>;
  /** Synchronously fence client operations on `popstate`/BFCache, after the browser changed URL. */
  readonly onBeforeReload?: () => void;
  /**
   * A route change Router may stream (the navigation coordinator's answer). Such a link,
   * traversal or Router navigation stays native; every other route change keeps the document path.
   */
  readonly streamed?: (target: URL) => boolean;
  /** True while Router writes its own history entry for a streamed navigation. */
  readonly passHistoryWrite?: () => boolean;
}

/** Releases the guard; `assign`/`reload` take the guarded document path explicitly. */
export type DocumentNavigationGuard = (() => void) &
  Readonly<{
    assign(target: URL, replace: boolean): void;
    reload(): void;
  }>;

export function guardDocumentNavigation(
  view: Window,
  options: DocumentNavigationGuardOptions = {},
): DocumentNavigationGuard {
  const location = view.location;
  const history = view.history;
  const documentLifetime = options.lifetime === "document";
  const hostOnly = options.lifetime === "host-paths";
  const hostPaths = hostOnly || options.hostPaths === true;
  const reserved = (target: URL): boolean =>
    hostPaths &&
    (!hostOnly || !released) &&
    target.origin === location.origin &&
    isBrowserHostPath(target.pathname);
  const initialDocumentRoute = new URL(location.href);
  initialDocumentRoute.hash = "";
  let released = false;
  const sameRoute = (left: string | URL, right: string | URL): boolean => {
    const a = new URL(left, location.href);
    const b = new URL(right, location.href);
    a.hash = "";
    b.hash = "";
    return a.href === b.href;
  };
  const hideMountedApplication = (): void => {
    const mount = view.document.querySelector<HTMLElement>(PROJECT_APPLICATION_MOUNT_SELECTOR);
    if (mount !== null) {
      mount.inert = true;
      mount.setAttribute("inert", "");
      mount.hidden = true;
      mount.setAttribute("aria-hidden", "true");
      mount.style.setProperty("visibility", "hidden", "important");
    }
  };
  const fenceAndHide = (): void => {
    try {
      options.onBeforeReload?.();
    } finally {
      hideMountedApplication();
    }
  };
  const recoverNavigationFailure = (cause: unknown): void => {
    try {
      hideMountedApplication();
    } finally {
      const recover = options.onNavigationFailure;
      if (recover === undefined) {
        location.reload();
      } else {
        try {
          const recovery = recover(cause);
          if (recovery !== undefined) void Promise.resolve(recovery).catch(() => location.reload());
        } catch {
          location.reload();
        }
      }
    }
  };
  const assignDocument = (target: URL, replace: boolean): void => {
    if (documentLifetime || hostOnly) {
      let terminal: void | boolean | PromiseLike<void | boolean>;
      try {
        // Invoke directly: the synchronous prefix must close managed-operation admission before
        // the intercepted event/Router hook returns. Only its active-delivery drain is awaited.
        terminal = options.onBeforeNavigation?.();
      } catch (cause) {
        recoverNavigationFailure(cause);
        return;
      }
      const navigate = (): void => {
        try {
          hideMountedApplication();
          if (replace) location.replace(target.href);
          else location.assign(target.href);
        } catch (cause) {
          recoverNavigationFailure(cause);
        }
      };
      if (terminal === false) return;
      if (terminal === undefined || terminal === true) {
        navigate();
      } else {
        void Promise.resolve(terminal).then((proceed) => {
          if (proceed !== false) navigate();
        }, recoverNavigationFailure);
      }
      return;
    }
    // The bootstrap lifetime keeps its historical immediate navigation behavior.
    if (replace) location.replace(target.href);
    else location.assign(target.href);
  };
  const reloadDocument = (event?: Event): void => {
    if (!documentLifetime && !hostOnly && !reserved(new URL(location.href))) return;
    try {
      fenceAndHide();
    } finally {
      event?.stopImmediatePropagation();
      location.reload();
    }
  };
  const onClick = (event: MouseEvent): void => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.altKey ||
      event.ctrlKey ||
      event.shiftKey
    )
      return;
    const anchor = event
      .composedPath()
      .find(
        (node): node is HTMLAnchorElement =>
          (node as Partial<Node>).nodeName === "A" &&
          typeof (node as Partial<HTMLAnchorElement>).href === "string",
      );
    const currentContext =
      anchor?.target === "" ||
      ((documentLifetime || hostPaths) && anchor?.target.toLowerCase() === "_self");
    if (
      anchor === undefined ||
      !currentContext ||
      anchor.hasAttribute("download") ||
      (anchor.getAttribute("rel") ?? "").split(/\s+/u).includes("external")
    )
      return;
    let url: URL;
    try {
      url = new URL(anchor.href);
    } catch {
      return;
    }
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.origin !== location.origin)
      return;
    if (!reserved(url)) {
      if (released || hostOnly) return;
      if (documentLifetime && sameRoute(url, location.href)) return;
      if (documentLifetime && options.streamed?.(url) === true) return;
    }
    event.preventDefault();
    assignDocument(url, false);
  };
  const elsewhere = (url: string | URL | null | undefined): URL | undefined => {
    if (url === undefined || url === null || url === "") return undefined;
    const next = new URL(url, location.href);
    const current = new URL(location.href);
    next.hash = "";
    current.hash = "";
    return next.href === current.href ? undefined : new URL(url, location.href);
  };
  const leaveHook: NativeRouterLeaveHook = (config, browserHistory, createBeforeLeave) => {
    const routerHistory = browserHistory() as {
      readonly utils?: { readonly beforeLeave?: { current?: unknown } };
    };
    const slot = routerHistory.utils?.beforeLeave;
    if (slot === undefined || slot === null || typeof slot !== "object") return config;
    const own = createBeforeLeave() as RouterLeaveGuard;
    const guard: RouterLeaveGuard = {
      subscribe: (listener) => own.subscribe(listener),
      confirm(to, options) {
        const next = typeof to === "string" ? new URL(to, location.href) : undefined;
        const target =
          next !== undefined && reserved(next)
            ? next
            : released || hostOnly || typeof to !== "string"
              ? undefined
              : elsewhere(to);
        if (target === undefined) return own.confirm(to, options);
        assignDocument(target, options?.replace === true);
        return false;
      },
    };
    slot.current = guard;
    const scrollRestoration = (config as { readonly scrollRestoration?: unknown })
      .scrollRestoration;
    // A Router given a history restores scroll only when asked; without one it does by default.
    return { ...config, history: routerHistory, scrollRestoration: scrollRestoration ?? true };
  };
  const hookKey = Symbol.for(NATIVE_ROUTER_LEAVE_HOOK_KEY);
  const hooks = view as unknown as Record<symbol, NativeRouterLeaveHook | undefined>;
  hooks[hookKey] = leaveHook;
  const push = history.pushState;
  const replace = history.replaceState;
  const own = {
    push: Object.hasOwn(history, "pushState"),
    replace: Object.hasOwn(history, "replaceState"),
  };
  if (!hostOnly) {
    history.pushState = function pushState(
      state: unknown,
      unused: string,
      url?: string | URL | null,
    ): void {
      if (options.passHistoryWrite?.() === true) return push.call(history, state, unused, url);
      const target = elsewhere(url);
      if (target === undefined) return push.call(history, state, unused, url);
      assignDocument(target, false);
    };
    history.replaceState = function replaceState(
      state: unknown,
      unused: string,
      url?: string | URL | null,
    ): void {
      if (options.passHistoryWrite?.() === true) return replace.call(history, state, unused, url);
      const target = elsewhere(url);
      if (target === undefined) return replace.call(history, state, unused, url);
      assignDocument(target, true);
    };
  }
  view.addEventListener("click", onClick, { capture: true });
  const onPopState = (event: PopStateEvent): void => {
    if (
      reserved(new URL(location.href)) ||
      (!released &&
        documentLifetime &&
        !sameRoute(location.href, initialDocumentRoute) &&
        options.streamed?.(new URL(location.href)) !== true)
    )
      reloadDocument(event);
  };
  const onPageShow = (event: PageTransitionEvent): void => {
    if (!released && documentLifetime && event.persisted) reloadDocument(event);
  };
  if (documentLifetime || hostPaths) {
    view.addEventListener("popstate", onPopState, { capture: true });
    view.addEventListener("pageshow", onPageShow, { capture: true });
  }
  return Object.assign(
    () => {
      if (released) return;
      released = true;
      if (!hostPaths || hostOnly) {
        if (hooks[hookKey] === leaveHook) delete hooks[hookKey];
        view.removeEventListener("click", onClick, { capture: true });
      }
      if (documentLifetime || hostPaths) {
        if (!hostPaths || hostOnly) {
          view.removeEventListener("popstate", onPopState, { capture: true });
        }
        view.removeEventListener("pageshow", onPageShow, { capture: true });
      }
      if (hostOnly) return;
      if (own.push) history.pushState = push;
      else delete (history as Partial<History>).pushState;
      if (own.replace) history.replaceState = replace;
      else delete (history as Partial<History>).replaceState;
    },
    Object.freeze({
      assign: (target: URL, replace: boolean): void => assignDocument(target, replace),
      reload: (): void => reloadDocument(),
    }),
  );
}

/** KST_SSR_DOCUMENT_NOT_ACCEPTED: an SSR shell the browser did not accept; the page starts without hydrating it. */
export function bootstrapNotAcceptedDiagnostic(
  reason: Extract<BootstrapShellOutcome, { kind: "rejected" }>["reason"],
): ClientRevisionBootDiagnostic {
  return Object.freeze({
    code: "KST_SSR_DOCUMENT_NOT_ACCEPTED",
    fault: "system",
    repairId: "report-system-fault",
    message: `KST_SSR_DOCUMENT_NOT_ACCEPTED: the server-rendered document was not accepted (${reason}); starting client-side`,
    params: Object.freeze({ reason }),
  });
}

/**
 * KST_SSR_DOCUMENT_NOT_ACCEPTED: the hydrated document never completed. Its pending sections stay held; already
 * hydrated UI stays live and the page reloads on the next promotion.
 */
export function bootstrapIncompleteDiagnostic(
  reason: IncompleteBootstrapReason,
): ClientRevisionBootDiagnostic {
  return Object.freeze({
    code: "KST_SSR_DOCUMENT_NOT_ACCEPTED",
    fault: "system",
    repairId: "report-system-fault",
    message: `KST_SSR_DOCUMENT_NOT_ACCEPTED: the server-rendered document did not complete (${reason}); its pending sections stay unrendered`,
    params: Object.freeze({ reason }),
  });
}

/**
 * Remove the server-rendered root and its stylesheet link. Only used before any authored code ran
 * on them (a rejected shell, or a failed hydrated preparation), so the fallback render never sits
 * beside them.
 */
export function discardServerRenderedRoot(parsed: ParsedProjectBootstrapShell): void {
  parsed.ssrRoot?.remove();
  parsed.releaseStylesheet?.remove();
}

/**
 * One failed server fragment the browser recovers at its native boundary. `recovered`
 * settles once that boundary's fresh render settled and never while it has not (a fresh render
 * that fails again never confirms, so the runtime exposes no observed browser failure to report).
 */
export interface ProjectHydrationRecoveryObservation {
  readonly attemptId: BootstrapShellGrantV1["attemptId"];
  readonly release: BootstrapShellGrantV1["release"];
  /** The host's plan occurrences whose fragment failed (from the terminal witness). */
  readonly witnessFailedBoundaries: readonly Readonly<{
    declarationSlot: string;
    siteId: string;
  }>[];
  /** Solid's hydration ids of the failed fragments, final at hydration end. */
  readonly failedBoundaries: readonly string[];
  recovered(boundary: string): Promise<void>;
}

/** Called once per fragment whose fresh render confirmed inside the recovery window. */
export type ProjectHydrationRecoveryReporter = (
  confirmation: Readonly<{
    attemptId: BootstrapShellGrantV1["attemptId"];
    release: BootstrapShellGrantV1["release"];
    boundary: string;
    outcome: "recovered";
  }>,
) => void;

/**
 * The gateway records recovery reports for 60 s after document completion. The browser stops
 * waiting after the same span from hydration, which is later, so it never reports into a window
 * it cannot know is still open for longer than that.
 */
const PROJECT_BOOTSTRAP_RECOVERY_WINDOW_MS = 60_000;

/** Wire every failed fragment's confirmation to the reporter: once each, and only in the window. */
export function observeHydrationRecovery(
  observation: ProjectHydrationRecoveryObservation,
  report: ProjectHydrationRecoveryReporter,
  windowMs: number = PROJECT_BOOTSTRAP_RECOVERY_WINDOW_MS,
): void {
  for (const boundary of new Set(observation.failedBoundaries)) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const closed = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), windowMs);
    });
    void Promise.race([observation.recovered(boundary).then(() => true as const), closed]).then(
      (confirmed) => {
        clearTimeout(timer);
        if (confirmed) {
          report(
            Object.freeze({
              attemptId: observation.attemptId,
              release: observation.release,
              boundary,
              outcome: "recovered" as const,
            }),
          );
        }
      },
      () => {
        clearTimeout(timer);
      },
    );
  }
}

/** The product reporter: one `bootstrap-recovery` report per confirmation; refusals are final. */
export function transportRecoveryReporter(
  transport: Pick<ProjectBrowserTransport, "postRecoveryReport">,
): ProjectHydrationRecoveryReporter | undefined {
  const post = transport.postRecoveryReport?.bind(transport);
  if (post === undefined) return undefined;
  return (confirmation) => {
    void post({
      revision: 1,
      kind: "bootstrap-recovery",
      attemptId: confirmation.attemptId,
      boundary: confirmation.boundary,
      outcome: confirmation.outcome,
    }).catch(() => undefined);
  };
}
