/**
 * Browser navigation coordinator.
 *
 * Router accepts a navigation (authored leave guards first); this coordinator turns it into one
 * monotone epoch, asks the host to admit it, and issues every destination level delivery the host
 * selected in parallel. Router's level calls bind to those deliveries. A newer accepted intent
 * adopts in-flight deliveries whose Frame address the new destination also renders and
 * retires the rest: rights are revoked synchronously, the source fed to native Frames is errored,
 * the fetch is aborted, the host drops late records and the store purges. Nothing waits for a
 * retired response. The completed route advances only when every destination level has its
 * terminal witness and Router presented the target; the route receipt then asks the host to
 * confirm it as the exact recovery target.
 *
 * Three facts stay distinct: the current attempt (host-admitted pending destination), Router's
 * presented location and `confirmed` (the last browser-confirmed completed URL and image).
 *
 * An image promotion of this levelled document is one more attempt at the current
 * destination, whose levels stream under the successor image while the island binding gate stays closed;
 * its route receipt commits B. A newer route intent never waits for it: before any promotion record
 * applied, the staged successor aborts and the promotion runs again once the new destination
 * settled; after, the document hands off to the newest URL on a host-selected exact image.
 */
import type { ServerEvidenceAttempt } from "@karst/client-runtime/page-observation";
import { deliveryObservationEvidenceV1 } from "./delivery-observation-evidence";
import {
  UiDeliveryProtocolErrorV1,
  readUiDeliveryFramesV1,
  UI_NAVIGATION_LEVEL_ISSUES_PER_EPOCH_V1,
  uiNativeSlotAddressV1,
  uiRouteLevelFrameAddressV1,
  uiRouteLevelFrameIdV1,
  uiPlanSiteKeyV1,
  type ClientRevisionBootDiagnostic,
  type UiConfirmedRouteV1,
  type UiDeliveryRecordEnvelopeV1,
  type UiDeliveryUrlV1,
  type UiNavigationAdmissionV1,
  type UiPlanV1,
  type UiRouteLevelTargetV1,
  type UiRouteV1,
} from "@karst/atlas";
import { workMark } from "@karst/crypto/work";
import { isBrowserHostPath } from "@karst/os/browser-layout";

import type { ProjectBrowserCursorV1, ProjectBrowserReleaseV1 } from "./project-browser-protocol";
import {
  ProjectUiRecoveryUnavailableErrorV1,
  ProjectUiSettlementTerminalErrorV1,
  uiRecoveryUnavailableDiagnosticV1,
  type ProjectBrowserTransport,
} from "./project-browser-transport";
import {
  assertUiNavigationOpen,
  createUiNativeRecordGuard,
  UI_FAULT_AFTER_APPLICATION_CODES,
  UiNativeGuardErrorV1,
} from "./project-ui-native-guard";

/** The runtime's `UiRouteNavigationPortV1` (client-runtime image `ui-route-navigation.ts`), called by Router. */
export interface ProjectUiNavigationPort {
  intent(
    input: Readonly<{
      url: UiDeliveryUrlV1;
      replace: boolean;
      scroll: boolean;
      traversal: boolean;
    }>,
  ): "stream" | "document";
  level(
    request: Readonly<{
      routeId: string;
      params: Readonly<Record<string, string>>;
      search: boolean;
      firstRender?: boolean;
    }>,
  ): string | Promise<string>;
  mounted(routeId: string, address: string): void;
  released(routeId: string, address: string): void;
  presented(url: UiDeliveryUrlV1): void;
  writeHistory(write: () => void): void;
}

/** The runtime's `UiRouteNavigationNativeV1`. */
export interface ProjectUiNativeNavigation {
  match(pathname: string):
    | readonly Readonly<{
        routeId: string;
        params: Readonly<Record<string, string>>;
        render: UiRouteV1["render"];
        search: boolean;
        streamable: boolean;
      }>[]
    | null;
  deliver(
    input: Readonly<{ routeId: string; address: string; records: AsyncIterable<string> }>,
  ): Readonly<{
    firstApplied: Promise<void>;
    applied: Promise<void>;
    readonly errored: boolean;
    /** Rejects when the delivery's error record reached a level no authored error owner encloses. */
    readonly unowned: Promise<never>;
    retire(): void;
  }>;
  afterSettled(fn: () => void): void;
  rerender(routeId: string): void;
  /** An authored error owner encloses this level's current render. */
  errorOwned(routeId: string): boolean;
}

export interface ProjectUiNavigationMount {
  readonly plan: UiPlanV1;
  /** The mounted revision's issuer plan digest and native data string, admitted at its decode. */
  readonly planDigest: string;
  readonly nativeDataDigest: string;
  readonly clientModuleSet: string;
  readonly imageId: string;
  readonly release: ProjectBrowserReleaseV1;
  readonly root: HTMLElement;
  readonly navigation?: ProjectUiNativeNavigation;
}

export interface ProjectUiNavigationOptions {
  readonly karstbox?: boolean;
  readonly transport: ProjectBrowserTransport;
  readonly browserClientId: string;
  readonly mounted: () => ProjectUiNavigationMount | undefined;
  readonly cursor: () => ProjectBrowserCursorV1 | undefined;
  /** The document path to a destination Router may not stream (document navigation). */
  readonly documentNavigate: (url: UiDeliveryUrlV1, replace: boolean) => void;
  /** A traversal already moved the location: load it as a document. */
  readonly documentReload: () => void;
  /** A current delivery failed after application: close operations and fence the document now. */
  readonly halt: () => void;
  /** After the host reserved exact recovery: load the host-selected recovery URL. */
  readonly recover: (url: UiDeliveryUrlV1) => void;
  /**
   * After the host reserved a promotion handoff: load `url` as a document. A traversal already
   * moved the location there (reload it); otherwise push or replace per the intent's own policy.
   */
  readonly handoff?: (url: UiDeliveryUrlV1, replace: boolean, traversal: boolean) => void;
  /** Settlement retry bound; tests shorten it. */
  readonly settleDeadlineMs?: number;
}

export interface ProjectUiNavigation {
  readonly port: ProjectUiNavigationPort;
  /** The bootstrap was accepted and its root installed: navigation may stream from now on. */
  enable(bootstrap: UiConfirmedRouteV1): boolean;
  /** Streaming is enabled, the mounted document is levelled and nothing halted it. */
  readonly active: boolean;
  /** Whether Router may stream a navigation to this URL now (the document guard's question). */
  streamable(url: URL): boolean;
  /** True while Router writes its own history entry. */
  readonly writingHistory: boolean;
  /**
   * A route attempt or a promotion is open: admitting, streaming, presenting or exchanging its
   * receipt. The page port's settle question.
   */
  readonly attemptOpen: boolean;
  /**
   * Runs `go` and answers how Router's intent inside it was decided: `stream` (in place) or
   * `document`; undefined when no per-level Router asked. The page port wraps the link click it
   * dispatches in this, since a click Router took can still end as a document navigation.
   */
  observeIntent(go: () => void): "stream" | "document" | undefined;
  /** Last browser-confirmed completed route: the exact recovery target. */
  readonly confirmed: UiConfirmedRouteV1 | undefined;
  /**
   * Promote the mounted levelled document to a certified server-only successor by re-issuing
   * the current destination's levels under it. Waits for the current attempt to settle; a newer
   * route intent defers it before application and hands the document off after.
   */
  promote(request: ProjectUiPromotionRequest): Promise<ProjectUiPromotionOutcome>;
  /**
   * A durable action committed (or data changed): bring the current destination's server levels up
   * to date in place. While an attempt is in flight it continues and the refresh is owed: it runs
   * against the destination that is current once that attempt settles, for the levels whose
   * content predates the change. False when not active.
   */
  refresh(): boolean;
  dispose(): void;
}

/** A staged successor: B's plan and bindings, prepared while the operation gate is closed. */
interface ProjectUiPromotionStage {
  readonly plan: UiPlanV1;
  readonly planDigest: string;
  readonly nativeDataDigest: string;
  readonly clientModuleSet: string;
  /** Bind B's host image once the host admitted the promotion attempt. */
  bindServerImage(imageId: string): void;
  /** Commit B's bindings and installed release/cursor, then reopen operations. Synchronous. */
  commit(): void;
  /** Abort the staged successor and reopen A's operations. Idempotent. */
  abort(): void;
}
interface ProjectUiPromotionRequest {
  readonly release: ProjectBrowserReleaseV1;
  readonly cursor: ProjectBrowserCursorV1;
  /**
   * Close operations, drain durable host outcomes and stage B. `retained` keeps A (a pre-application
   * refusal); `reload` takes the exact-image document path. An aborted `signal` means a newer route
   * intent preempted the staging: reopen A at once.
   */
  stage(signal: AbortSignal): Promise<ProjectUiPromotionStage | "retained" | "reload">;
}
/**
 * `committed`: B is installed; `retained`: refused before application, A kept; `reload`: the host
 * refused B as a streamed successor; `handoff`: a newer intent replaced the document after B's
 * application began; `terminal`: a genuine post-application failure; `superseded`: a newer promotion.
 */
type ProjectUiPromotionOutcome =
  | "committed"
  | "retained"
  | "reload"
  | "handoff"
  | "terminal"
  | "superseded";

interface Promotion {
  readonly request: ProjectUiPromotionRequest;
  readonly resolve: (outcome: ProjectUiPromotionOutcome) => void;
  /** Staging or streaming now; false while it waits for the current attempt to settle. */
  running: boolean;
  /**
   * A record of any of its levels reached the document. Monotone: a re-issue replaces a painted
   * level with an unpainted one, but B's partial DOM stays on screen.
   */
  applied: boolean;
  controller?: AbortController;
  stage?: ProjectUiPromotionStage;
}

type Accepted = Extract<UiNavigationAdmissionV1, { kind: "navigation-accepted" }>;

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((settle, refuse) => {
    resolve = settle;
    reject = refuse;
  });
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

const NEVER = new Promise<never>(() => undefined);
/**
 * Suffix of a bootstrap search level's local address: its host-validated address is unknown until
 * an admission names it, so the next attempt that keeps the level re-issues and rebinds it.
 */
const BOOTSTRAP_LOCAL = ":bootstrap";

interface Level {
  readonly routeId: string;
  readonly target: UiRouteLevelTargetV1;
  readonly address: string;
  /** The accepted attempt that issued this delivery; its open is checked against it. */
  readonly admission: Accepted;
  /** Current owning epoch; moves on adoption. */
  epoch: number;
  /** A level of a promotion attempt: it streams under the staged successor's plan and release. */
  readonly promotion?: Promotion;
  /** Changes observed before this delivery was requested: its host snapshot includes them. */
  readonly basis: number;
  /** Earlier deliveries of this level in its attempt that the host ended as superseded. */
  readonly reissues: number;
  readonly controller: AbortController;
  deliveryId?: string;
  /** This delivery's server observation evidence; undefined when the page tracks nothing. */
  evidence?: ServerEvidenceAttempt;
  state: "issuing" | "streaming" | "complete" | "failed" | "retired";
  /** Browser fact: a native record of this delivery was forwarded (not the host `opened` fact). */
  applicationStarted: boolean;
  native?: ReturnType<ProjectUiNativeNavigation["deliver"]>;
  /**
   * First visible record or completion ("painted"), retirement ("retired"), or a pre-application
   * refusal (rejected only under an authored error owner; otherwise the document path).
   */
  readonly first: Deferred<"painted" | "retired">;
}

interface Attempt {
  readonly epoch: number;
  url: UiDeliveryUrlV1;
  readonly chain: NonNullable<ReturnType<ProjectUiNativeNavigation["match"]>>;
  readonly traversal: boolean;
  readonly refresh: boolean;
  /** Changes observed when this attempt began; a refresh re-issues only content older than it. */
  readonly basis: number;
  /** The intent's own history policy, kept for the document path of a refused admission. */
  readonly replace: boolean;
  /** Refused, or a level failed before application: the same URL navigates again. */
  failed: boolean;
  /** Handed to the document path: its level calls never settle. */
  document: boolean;
  admission?: Accepted;
  readonly admitted: Deferred<Accepted | undefined>;
  /** This attempt re-renders the current destination under a promoted successor image. */
  readonly promotion?: Promotion;
  presented: boolean;
  receipt: boolean;
  /** The route receipt exchange finished (or was not needed). */
  receipted: boolean;
}

const sameUrl = (left: UiDeliveryUrlV1, right: UiDeliveryUrlV1): boolean =>
  left.pathname === right.pathname && left.search === right.search;
const sameParams = (
  left: Readonly<Record<string, string>>,
  right: Readonly<Record<string, string>>,
): boolean =>
  JSON.stringify(Object.entries(left).sort()) === JSON.stringify(Object.entries(right).sort());
const levelAddress = (routeId: string, params: Readonly<Record<string, string>>): string =>
  uiRouteLevelFrameAddressV1({ frameId: uiRouteLevelFrameIdV1(routeId), params });

class RetiredLevel extends Error {}
/**
 * KST_UI_NAVIGATION_STEP_REFUSED: the host refused a step of a current streamed navigation (not a fault of a delivery). A
 * retired attempt's answers never reach here; they are discarded without a diagnostic.
 */
class NavigationRefused extends Error {
  constructor(
    readonly step: "intent" | "level" | "receipt",
    readonly reason: string,
  ) {
    super(
      `KST_UI_NAVIGATION_STEP_REFUSED: UI navigation ${step} was refused by the host (${reason})`,
    );
  }
}
/** The host's coded level-issue refusals (`ui-frame-delivery.ts` `#issueLevel`), by KST_UI_NAVIGATION_STEP_REFUSED reason. */
const LEVEL_REFUSALS: Readonly<Record<string, string>> = Object.freeze({
  "navigation-superseded": "superseded",
  "navigation-issue-budget": "issue-budget",
  "navigation-target": "target",
  "exact-image-unavailable": "image-unavailable",
});
async function levelRefusal(response: Response): Promise<Error> {
  if (response.status === 409) {
    const body = (await response
      .clone()
      .json()
      .catch(() => null)) as { revision?: unknown; kind?: unknown; reason?: unknown } | null;
    const reason =
      body?.revision === 1 && body.kind === "refused" && typeof body.reason === "string"
        ? LEVEL_REFUSALS[body.reason]
        : undefined;
    if (reason !== undefined) return new NavigationRefused("level", reason);
  }
  return new TypeError(`UI navigation level was refused with HTTP ${response.status}`);
}
/** The host ended a level render because a commit moved its data past the render's accepted head. */
class SupersededSnapshot extends Error {
  constructor() {
    super("UI route level render was superseded by committed data");
  }
}
/** Re-issues of one level per attempt after host supersession; the next supersession faults. */
const REISSUE_LIMIT = UI_NAVIGATION_LEVEL_ISSUES_PER_EPOCH_V1 - 1;

function diagnosticOf(error: unknown, terminal: boolean): ClientRevisionBootDiagnostic {
  const protocol = error instanceof UiDeliveryProtocolErrorV1 ? error : undefined;
  const native = error instanceof UiNativeGuardErrorV1 ? error : undefined;
  const coded = protocol?.code ?? native?.code;
  if (!terminal && error instanceof SupersededSnapshot) {
    // Commits kept moving the level's data during every re-issue: retry after they settle.
    return Object.freeze({
      code: "KST_UI_DELIVERY_SUPERSEDED",
      fault: "system",
      repairId: "retry-after",
      message: "UI route level was superseded by committed data on every re-issue",
      params: Object.freeze({ reason: "superseded" }),
    });
  }
  // A refusal after application (a promotion level re-issued once B applied) is terminal.
  if (!terminal && error instanceof NavigationRefused) {
    return Object.freeze({
      code: "KST_UI_NAVIGATION_STEP_REFUSED",
      fault: "system",
      repairId: "report-system-fault",
      message: "UI navigation was refused by the host",
      params: Object.freeze({ step: error.step, reason: error.reason }),
    });
  }
  return Object.freeze({
    code:
      coded === undefined
        ? terminal
          ? "KST_UI_DELIVERY_FAILED_AFTER_APPLY"
          : "KST_UI_DELIVERY_REFUSED_BEFORE_APPLY"
        : terminal
          ? UI_FAULT_AFTER_APPLICATION_CODES[coded]
          : coded,
    fault: "system",
    repairId: terminal
      ? "reload-exact-predecessor"
      : protocol === undefined && native === undefined
        ? "retry-after"
        : "report-system-fault",
    message:
      protocol !== undefined
        ? "UI delivery protocol refused"
        : native !== undefined
          ? "UI native record crossed its admitted ownership boundary"
          : terminal
            ? "UI delivery stopped after visible application"
            : "UI delivery was refused before visible application",
    params:
      protocol?.params ??
      Object.freeze({
        reason: native?.reason ?? (terminal ? "terminal-ui-delivery" : "preapplication-refusal"),
      }),
  });
}

export function createProjectUiNavigation(
  options: ProjectUiNavigationOptions,
): ProjectUiNavigation {
  const transport = options.transport;
  const settleDeadlineMs = options.settleDeadlineMs ?? 5_000;
  let enabled = false;
  let halted = false;
  let writing = 0;
  let nextEpoch = 0;
  let confirmed: UiConfirmedRouteV1 | undefined;
  let confirmedEpoch = 0;
  let presentedUrl: UiDeliveryUrlV1 | undefined;
  let attempt: Attempt = {
    epoch: 0,
    url: { pathname: "", search: "" },
    chain: [],
    traversal: false,
    refresh: false,
    basis: 0,
    replace: false,
    failed: false,
    document: false,
    admitted: deferred(),
    presented: true,
    receipt: true,
    receipted: true,
  };
  /** Durable changes observed (actions committed); a level's content is current from its basis on. */
  let changes = 0;
  /** The one promotion waiting for, staging or streaming its attempt. */
  let promotion: Promotion | undefined;
  const levels = new Set<Level>();
  /** Router level → the Frame address it currently shows. */
  const mounted = new Map<string, string>();
  /**
   * Live Router renders per level and address. Router can dispose an older render of a level after
   * a newer one mounted the same address (a transition abandoned and the level rendered again);
   * that late release must not unmount the newer render.
   */
  const renders = new Map<string, number>();
  /**
   * Address → whether its resident content came from a completed delivery, the changes its
   * snapshot includes (the bootstrap document's own levels include none after it) and the URL it
   * rendered (undefined for the bootstrap document's levels until `enable` names that URL).
   */
  const content = new Map<
    string,
    Readonly<{ state: "complete" | "partial"; basis: number; url?: UiDeliveryUrlV1 }>
  >();
  /**
   * A server level whose render reads Router location state outside its args (`UiRouteV1.location`):
   * its address stays while that state changes, so its content is only current for its own URL.
   */
  const locationSensitive = (routeId: string): boolean =>
    mount()?.plan.routes?.find((route) => route.routeId === routeId)?.location === true;
  /**
   * Retained without a new delivery: complete content, for a refresh no older than its basis, and
   * for a location-sensitive level rendered at this attempt's URL.
   */
  const retained = (routeId: string, address: string, current: Attempt): boolean => {
    const resident = content.get(address);
    return (
      resident?.state === "complete" &&
      (!current.refresh || resident.basis >= current.basis) &&
      (!locationSensitive(routeId) ||
        (resident.url !== undefined && sameUrl(resident.url, current.url)))
    );
  };

  const mount = (): ProjectUiNavigationMount | undefined => options.mounted();
  const native = (): ProjectUiNativeNavigation | undefined => mount()?.navigation;
  const active = (): boolean =>
    enabled &&
    !halted &&
    native() !== undefined &&
    transport.navigateUi !== undefined &&
    transport.receiptUi !== undefined &&
    transport.openUiFrames !== undefined;
  const report = (
    release: ProjectBrowserReleaseV1,
    diagnostic: ClientRevisionBootDiagnostic,
  ): void => {
    void transport.postDiagnostic?.(release, diagnostic).catch(() => undefined);
  };
  const live = (level: Level): boolean =>
    level.state !== "retired" && level.state !== "failed" && !halted;
  const chainFor = (url: UiDeliveryUrlV1): Attempt["chain"] | null => {
    if (options.karstbox === true && isBrowserHostPath(url.pathname)) return null;
    const chain = native()?.match(url.pathname) ?? null;
    return chain !== null && chain.length > 0 && chain.every((level) => level.streamable)
      ? chain
      : null;
  };

  const settle = async (
    level: Level,
    outcome: "complete" | "released" | "terminal" | "superseded",
  ): Promise<boolean> => {
    const selected = mount();
    if (
      level.deliveryId === undefined ||
      selected === undefined ||
      transport.settleUiDelivery === undefined
    )
      return false;
    const deadline = Date.now() + settleDeadlineMs;
    for (;;) {
      try {
        await transport.settleUiDelivery(
          { revision: 1, kind: "settle", deliveryId: level.deliveryId, outcome },
          level.promotion?.request.release ?? selected.release,
        );
        return true;
      } catch (error) {
        if (error instanceof ProjectUiSettlementTerminalErrorV1 || Date.now() >= deadline)
          throw error;
        if (outcome === "complete" && level.state === "retired") return false;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
  };

  /** A level's own content ends at the Frames of its (retained) child levels. */
  const nestedLevels = (levelRoot: Element): readonly Element[] => [
    ...levelRoot.querySelectorAll("[data-fid]"),
  ];

  const retire = (level: Level): void => {
    if (level.state === "retired") return;
    const settled = level.state === "complete" || level.state === "failed";
    // Superseded while applying: its partly applied server rows stop being selectable.
    if (level.applicationStarted && level.state === "streaming") {
      const levelRoot = mount()?.root.querySelector(`[data-fid="${level.address}"]`);
      if (levelRoot !== null && levelRoot !== undefined)
        level.evidence?.failed(levelRoot, nestedLevels(levelRoot));
    }
    // Revoke visible-application and settlement rights first, then end the source fed to native
    // Frames (errored, not closed), then abort the transport. Nothing here awaits the response.
    level.state = "retired";
    level.native?.retire();
    level.controller.abort(new DOMException("superseded", "AbortError"));
    level.first.resolve("retired");
    levels.delete(level);
    if (!settled) void settle(level, "superseded").catch(() => undefined);
  };

  /** The pending promotion ends with `outcome`; nothing of it runs again. */
  const endPromotion = (
    pending: Promotion | undefined,
    outcome: ProjectUiPromotionOutcome,
  ): void => {
    if (pending === undefined || promotion !== pending) return;
    promotion = undefined;
    pending.controller?.abort();
    pending.resolve(outcome);
  };

  const terminal = (level: Level, error: unknown): void => {
    if (halted) return;
    halted = true;
    const selected = mount();
    if (selected !== undefined) report(selected.release, diagnosticOf(error, true));
    options.halt();
    // The delivery that names the failure to the host. A promotion level re-issued after B applied
    // can fault before the host issued it; another issued level of its attempt names it then.
    const witness =
      level.deliveryId !== undefined
        ? level
        : [...levels].find(
            (other) =>
              other.epoch === level.epoch &&
              other.deliveryId !== undefined &&
              (other.state === "streaming" || other.state === "complete"),
          );
    for (const other of [...levels]) if (other !== level && other !== witness) retire(other);
    if (witness !== undefined && witness !== level) {
      witness.state = "failed";
      witness.native?.retire();
      witness.controller.abort();
    }
    endPromotion(promotion, "terminal");
    void (async () => {
      if (selected === undefined) return;
      let reserved: Readonly<{ url: UiDeliveryUrlV1 }>;
      try {
        if (witness?.deliveryId !== undefined)
          await settle(witness, "terminal").catch(() => undefined);
        if (transport.recoverUiDelivery === undefined)
          throw new ProjectUiRecoveryUnavailableErrorV1("host-unavailable");
        // The host selects the exact recovery URL and image (its last confirmed completed route);
        // this document's own view of `confirmed` is never the authority.
        // Re-issued levels may all be awaiting issue after B painted. The accepted epoch then
        // names the failure on this document's host-owned mount without a synthetic settlement.
        reserved = await transport.recoverUiDelivery(
          witness?.deliveryId === undefined
            ? { revision: 1, kind: "recover", epoch: level.epoch }
            : { revision: 1, kind: "recover", deliveryId: witness.deliveryId },
          selected.release,
        );
      } catch (error) {
        // The halted document stays fenced; the unavailable recovery is reported, never silent.
        report(selected.release, uiRecoveryUnavailableDiagnosticV1(error));
        return;
      }
      options.recover(reserved.url);
    })();
  };

  /**
   * The current attempt leaves streaming for the document path, as a refused admission does: its
   * other levels retire, the refusal is reported (never silent), and the host decides the
   * destination as a document. Router already moved the location.
   */
  const toDocument = (
    current: Attempt,
    diagnostic: ClientRevisionBootDiagnostic | undefined,
    except?: Level,
  ): void => {
    if (current.document) return;
    current.failed = true;
    current.document = true;
    current.admitted.resolve(undefined);
    for (const level of [...levels]) if (level !== except) retire(level);
    const selected = mount();
    if (selected !== undefined && diagnostic !== undefined) report(selected.release, diagnostic);
    if (current.traversal) options.documentReload();
    else options.documentNavigate(current.url, current.replace);
  };

  const fault = (level: Level, error: unknown): void => {
    if (!live(level)) return;
    level.state = "failed";
    level.native?.retire();
    level.controller.abort();
    if (level.applicationStarted) {
      // Partly applied HTML: none of the level's server rows stays selectable.
      const levelRoot = mount()?.root.querySelector(`[data-fid="${level.address}"]`);
      if (levelRoot !== null && levelRoot !== undefined)
        level.evidence?.failed(levelRoot, nestedLevels(levelRoot));
      terminal(level, error);
      return;
    }
    if (level.promotion !== undefined) {
      // A promotion is one transition: once any of its levels applied B, a fault is terminal.
      if (level.promotion.applied) {
        terminal(level, error);
        return;
      }
      // Before application: A stays whole and installed. Retire the attempt, abort B, report.
      void settle(level, "released").catch(() => undefined);
      if (level.epoch === attempt.epoch) {
        attempt.failed = true;
        for (const other of [...levels]) if (other.epoch === level.epoch) retire(other);
      }
      const selected = mount();
      if (selected !== undefined) report(selected.release, diagnosticOf(error, false));
      level.promotion.stage?.abort();
      endPromotion(level.promotion, "retained");
      return;
    }
    // Before application: no authored execution or live mutation; the confirmed route stays where
    // it was. Only an authored error owner may show the refusal: rejected under a level no
    // `<Errored>` covers, the level call would reach the root and halt reactivity over stale DOM.
    void settle(level, "released").catch(() => undefined);
    const current = level.epoch === attempt.epoch;
    const diagnostic = diagnosticOf(error, false);
    if (native()?.errorOwned(level.routeId) !== true) {
      if (current) {
        toDocument(attempt, diagnostic, level);
        return;
      }
      // A delivery the pending newer attempt asked to adopt: that attempt issues its own after
      // admission (or refuses the adoption), so this call is left pending.
      const selected = mount();
      if (selected !== undefined) report(selected.release, diagnostic);
      drainOwed();
      return;
    }
    if (current) attempt.failed = true;
    const selected = mount();
    if (selected !== undefined) report(selected.release, diagnostic);
    level.first.reject(error);
    drainOwed();
  };

  const receipt = async (current: Attempt, owned: readonly Level[]): Promise<void> => {
    const selected = mount();
    if (
      current !== attempt ||
      halted ||
      selected === undefined ||
      transport.receiptUi === undefined
    )
      return;
    const deliveries = owned.map((level) => level.deliveryId!).sort();
    const pending = current.promotion;
    const deadline = Date.now() + settleDeadlineMs;
    for (;;) {
      if (current !== attempt || halted) return;
      try {
        const answer = await transport.receiptUi(
          {
            revision: 1,
            kind: "route-receipt",
            epoch: current.epoch,
            url: current.url,
            releaseImageId: current.admission?.releaseImageId ?? selected.imageId,
            deliveries,
          },
          pending?.request.release ?? selected.release,
        );
        if (current !== attempt || halted) return;
        // Only a confirmation moves the recovery target, and never backwards.
        if (answer.kind === "route-confirmed" && answer.epoch >= confirmedEpoch) {
          confirmed = answer.route;
          confirmedEpoch = answer.epoch;
        }
        // The recovery target stays where it was. A host that already retired this attempt answers
        // `superseded`: normal, not reported. Any other refusal is a disagreement worth a code.
        if (
          answer.kind === "route-receipt-refused" &&
          answer.reason !== "superseded" &&
          pending === undefined
        ) {
          report(
            selected.release,
            diagnosticOf(new NavigationRefused("receipt", answer.reason), false),
          );
        }
        if (pending !== undefined) {
          // The host committed B at this confirmation; B's local bindings, release and cursor
          // commit now and the gate reopens. Anything else after B applied is terminal.
          if (answer.kind !== "route-confirmed") {
            terminal(
              owned[owned.length - 1]!,
              new TypeError(`UI promotion receipt refused: ${answer.reason}`),
            );
            return;
          }
          try {
            pending.stage!.commit();
          } catch (error) {
            terminal(owned[owned.length - 1]!, error);
            return;
          }
          endPromotion(pending, "committed");
        }
        return;
      } catch (error) {
        if (Date.now() >= deadline) {
          if (pending !== undefined) terminal(owned[owned.length - 1]!, error);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
  };

  /** Every destination level has its terminal witness (or is retained complete) and Router presented it. */
  const checkComplete = (): void => {
    const current = attempt;
    const admission = current.admission;
    if (
      current.epoch === 0 ||
      admission === undefined ||
      !current.presented ||
      current.receipt ||
      halted
    )
      return;
    const owned = [...levels].filter((level) => level.epoch === current.epoch);
    if (owned.some((level) => level.state !== "complete" || level.native?.errored === true)) return;
    for (const target of admission.levels) {
      const address = uiRouteLevelFrameAddressV1(target);
      if (owned.some((level) => level.address === address)) continue;
      const resident = content.get(address);
      if (
        mounted.get(target.routeId) === address &&
        resident?.state === "complete" &&
        (!locationSensitive(target.routeId) ||
          (resident.url !== undefined && sameUrl(resident.url, current.url)))
      )
        continue;
      return;
    }
    current.receipt = true;
    // Every destination level of a promotion has applied B and Router
    // presented it, so B is what the document shows (its local commit follows the receipt).
    if (current.promotion !== undefined) {
      workMark("browser.revision-applied", {
        path: "ui-levelled-promotion",
        versionId: current.promotion.request.release.versionId,
        revisionDigest: current.promotion.request.release.revision.digest,
        releaseImageId: admission.releaseImageId,
      });
    }
    const run = (): void => {
      void receipt(current, owned).finally(() => {
        current.receipted = true;
        drainOwed();
      });
    };
    const selectedNative = native();
    if (selectedNative === undefined) run();
    else selectedNative.afterSettled(run);
  };

  const levelSlots = (plan: UiPlanV1, routeId: string): ReadonlySet<string> => {
    const route = plan.routes?.find((row) => row.routeId === routeId);
    const sites = new Set(route?.slots.map(uiPlanSiteKeyV1) ?? []);
    return new Set(
      plan.slots.filter((slot) => sites.has(uiPlanSiteKeyV1(slot.site))).map(uiNativeSlotAddressV1),
    );
  };

  const open = async (level: Level): Promise<void> => {
    const selected = mount();
    const selectedNative = native();
    const promoted = level.promotion;
    const cursor = promoted?.request.cursor ?? options.cursor();
    try {
      if (
        selected === undefined ||
        selectedNative === undefined ||
        cursor === undefined ||
        transport.openUiFrames === undefined ||
        (promoted !== undefined && promoted.stage === undefined)
      ) {
        throw new TypeError("UI navigation has no mounted levelled document");
      }
      // A promotion level is B's: B's release, plan and image; its predecessor is the mounted A.
      const release = promoted?.request.release ?? selected.release;
      const plan = promoted?.stage!.plan ?? selected.plan;
      const planDigest = promoted?.stage!.planDigest ?? selected.planDigest;
      const nativeDataDigest = promoted?.stage!.nativeDataDigest ?? selected.nativeDataDigest;
      const clientModuleSet = promoted?.stage!.clientModuleSet ?? selected.clientModuleSet;
      const response = await transport.openUiFrames(
        { revision: 1, kind: "navigation", epoch: level.admission.epoch, routeId: level.routeId },
        release,
        level.controller.signal,
      );
      if (!live(level)) {
        await response.body?.cancel().catch(() => undefined);
        return;
      }
      if (!response.ok) throw await levelRefusal(response);
      if (response.body === null) throw new TypeError("UI delivery response has no body");
      const issued = response.headers.get("x-karst-ui-delivery-id");
      if (issued === null || !/^udd1_[0-9a-f]{32}$/u.test(issued))
        throw new TypeError("UI delivery response has no issued identity");
      level.deliveryId = issued;
      const frames = readUiDeliveryFramesV1(response.body)[Symbol.asyncIterator]();
      const first = await frames.next();
      if (!live(level)) return;
      if (first.done === true || first.value.kind !== "delivery-open")
        throw new TypeError("UI delivery has no open record");
      if (first.value.deliveryId !== issued)
        throw new TypeError("UI delivery open names another issue");
      assertUiNavigationOpen({
        open: first.value,
        clientId: options.browserClientId,
        imageId: level.admission.releaseImageId,
        release,
        cursor,
        plan,
        planDigest,
        nativeDataDigest,
        clientModuleSet,
        predecessorImageId: selected.imageId,
        admission: level.admission,
        target: level.target,
      });
      // The level's server rows, installed per envelope and retired with the level's Frame.
      const evidence = deliveryObservationEvidenceV1(
        first.value.deliveryId,
        first.value.versionId,
        first.value.cursor,
      );
      level.evidence = evidence;
      const guard = createUiNativeRecordGuard(plan, selected.root, {
        frameId: level.address,
        slots: levelSlots(plan, level.routeId),
        // Only the Frame bound to this delivery's address; an unmounted address has no live targets.
        root: () => selected.root.querySelector(`[data-fid="${level.address}"]`) ?? undefined,
      });
      level.state = "streaming";
      let completed = false;
      let pending: UiDeliveryRecordEnvelopeV1 | undefined;
      let dependencyDigest: string | undefined;
      const records = async function* (): AsyncGenerator<string> {
        for (;;) {
          if (!live(level)) throw new RetiredLevel();
          const next = await frames.next();
          if (!live(level)) throw new RetiredLevel();
          if (next.done === true) break;
          const frame = next.value;
          if (frame.kind === "record-envelope") {
            if (pending !== undefined) throw new TypeError("UI delivery has an unpaired envelope");
            if (
              dependencyDigest !== undefined &&
              dependencyDigest !== frame.dependencyAcceptanceDigest
            ) {
              throw new TypeError("UI delivery changed its accepted dependency snapshot");
            }
            dependencyDigest = frame.dependencyAcceptanceDigest;
            pending = frame;
            continue;
          }
          if (frame.kind === "native-record") {
            if (pending === undefined)
              throw new TypeError("UI delivery has an unpaired native record");
            guard.accept(frame.payload, pending);
            if (pending.observation !== undefined) evidence?.accept(pending.observation);
            pending = undefined;
            if (!level.applicationStarted) {
              level.applicationStarted = true;
              if (level.promotion !== undefined) level.promotion.applied = true;
              content.set(level.address, {
                state: "partial",
                basis: level.basis,
                url: level.admission.route,
              });
            }
            yield frame.payload;
            continue;
          }
          if (frame.kind === "delivery-complete") {
            completed = true;
            continue;
          }
          if (frame.kind === "delivery-abort") {
            throw frame.reason === "superseded"
              ? new SupersededSnapshot()
              : new TypeError(`UI delivery aborted: ${frame.reason}`);
          }
          throw new TypeError("UI delivery repeated its open record");
        }
        if (!completed || pending !== undefined)
          throw new TypeError("UI delivery lacked its terminal proof");
        guard.closeRecords();
      };
      const delivered = (level.native = selectedNative.deliver({
        routeId: level.routeId,
        address: level.address,
        records: records(),
      }));
      void level.native.firstApplied.then(
        () => {
          if (live(level)) level.first.resolve("painted");
        },
        () => undefined,
      );
      // An authored error record no authored `<Errored>` owns is an application fault of this
      // delivery (after application: terminal), never valid error UI and never a halted root.
      void delivered.unowned.catch((error: unknown) => {
        if (level.native === delivered) fault(level, error);
      });
      await level.native.applied;
      if (!live(level)) return;
      if (!completed) throw new TypeError("UI native application stopped before terminal proof");
      // An authored error record under B is a failed image transition, not a route error surface.
      if (promoted !== undefined && level.native.errored)
        throw new TypeError("UI promotion level rendered an error");
      guard.complete();
      const levelRoot = selected.root.querySelector(`[data-fid="${level.address}"]`);
      if (levelRoot !== null) evidence?.applied(levelRoot, nestedLevels(levelRoot));
      level.state = "complete";
      content.set(level.address, {
        state: level.native.errored ? "partial" : "complete",
        basis: level.basis,
        url: level.admission.route,
      });
      level.first.resolve("painted");
      await settle(level, "complete");
      checkComplete();
      drainOwed();
    } catch (error) {
      if (level.state === "retired" || error instanceof RetiredLevel) return;
      if (error instanceof SupersededSnapshot && reissue(level)) return;
      fault(level, error);
    }
  };

  /**
   * A durable commit moved the data under a level the current attempt is still rendering.
   * That is not a fault of the render, even after it painted: retire the delivery (no wait) and
   * issue the same level again for the same attempt, at the new head. The retired delivery's
   * partial content stays until the new delivery writes the same address. Never an action replay.
   * After {@link REISSUE_LIMIT} re-issues the next supersession is a fault (KST_UI_DELIVERY_SUPERSEDED before
   * application), so commits that never pause cannot re-issue a level without bound.
   */
  const reissue = (level: Level): boolean => {
    const current = attempt;
    const admission = current.admission;
    if (
      halted ||
      current.failed ||
      level.epoch !== current.epoch ||
      admission === undefined ||
      level.reissues >= REISSUE_LIMIT
    )
      return false;
    retire(level);
    issue(current, admission, level.target, level.reissues + 1);
    return true;
  };

  const issue = (
    owner: Attempt,
    admission: Accepted,
    target: UiRouteLevelTargetV1,
    reissues = 0,
  ): Level => {
    const level: Level = {
      routeId: target.routeId,
      target,
      address: uiRouteLevelFrameAddressV1(target),
      admission,
      epoch: owner.epoch,
      basis: changes,
      reissues,
      controller: new AbortController(),
      state: "issuing",
      applicationStarted: false,
      first: deferred(),
      ...(owner.promotion === undefined ? {} : { promotion: owner.promotion }),
    };
    levels.add(level);
    void open(level);
    return level;
  };

  const admit = (
    current: Attempt,
    answer: UiNavigationAdmissionV1 | undefined,
    adopt: readonly Level[],
    failure?: unknown,
  ): void => {
    if (current !== attempt || halted) {
      current.admitted.resolve(undefined);
      return;
    }
    const selected = mount();
    const pending = current.promotion;
    const servers = current.chain.filter((level) => level.render === "server");
    const identity = (accepted: Accepted): boolean =>
      (pending === undefined
        ? accepted.releaseImageId === selected!.imageId &&
          accepted.versionId === selected!.release.versionId
        : accepted.releaseImageId !== selected!.imageId &&
          accepted.versionId === pending.request.release.versionId) &&
      accepted.route.pathname === current.url.pathname &&
      accepted.route.search === current.url.search &&
      accepted.route.routeId === current.chain[current.chain.length - 1]!.routeId &&
      JSON.stringify(accepted.adopted) ===
        JSON.stringify(adopt.map((level) => level.deliveryId!).sort()) &&
      accepted.levels.length === servers.length &&
      accepted.levels.every(
        (target, index) =>
          target.routeId === servers[index]!.routeId &&
          sameParams(target.params, servers[index]!.params),
      );
    if (pending !== undefined) {
      // A promotion the host did not admit as a streamed successor: A stays installed. `unsupported`
      // (not a certified server-only successor of this document) takes the exact-image document
      // reload, as an island document's reload-required; anything else is a pre-application refusal.
      let outcome: ProjectUiPromotionOutcome | undefined;
      let diagnostic: ClientRevisionBootDiagnostic | undefined;
      if (answer === undefined || selected === undefined) {
        outcome = "retained";
        diagnostic = diagnosticOf(failure ?? new TypeError("UI promotion admission failed"), false);
      } else if (answer.kind === "navigation-refused") {
        outcome = answer.reason === "unsupported" ? "reload" : "retained";
      } else if (!identity(answer)) {
        outcome = "retained";
        diagnostic = diagnosticOf(
          new UiDeliveryProtocolErrorV1("identity", "navigation-accepted"),
          false,
        );
      } else {
        try {
          pending.stage!.bindServerImage(answer.releaseImageId);
        } catch (error) {
          outcome = "reload";
          diagnostic = diagnosticOf(error, false);
        }
      }
      if (outcome !== undefined) {
        current.failed = true;
        current.admitted.resolve(undefined);
        pending.stage?.abort();
        pending.stage = undefined;
        if (selected !== undefined && diagnostic !== undefined)
          report(selected.release, diagnostic);
        if (selected !== undefined && answer?.kind !== "navigation-refused") {
          // The host may have pinned B even when its answer failed browser admission. No level ID
          // exists yet; discard only this epoch while A stays usable. A newer intent never waits.
          const refusedOutcome = outcome;
          void (async () => {
            try {
              if (transport.discardUiPromotion === undefined)
                throw new TypeError("UI promotion discard is unavailable");
              await transport.discardUiPromotion(current.epoch, selected.release);
            } catch (error) {
              if (current === attempt && !halted)
                report(selected.release, diagnosticOf(error, false));
            }
            if (current === attempt && !halted) endPromotion(pending, refusedOutcome);
          })();
        } else endPromotion(pending, outcome);
        return;
      }
    }
    // Only the adopted deliveries are still live: `begin` retired the rest.
    const refuse = (diagnostic: ClientRevisionBootDiagnostic | undefined): void => {
      toDocument(current, diagnostic);
    };
    // A failed admission exchange (transport, gateway or an answer the codec refuses) still takes the
    // document path, but never silently: the current attempt reports it.
    if (answer === undefined || selected === undefined) {
      refuse(
        answer === undefined && failure !== undefined ? diagnosticOf(failure, false) : undefined,
      );
      return;
    }
    if (answer.kind === "navigation-refused") {
      refuse(diagnosticOf(new NavigationRefused("intent", answer.reason), false));
      return;
    }
    if (!identity(answer)) {
      refuse(diagnosticOf(new UiDeliveryProtocolErrorV1("identity", "navigation-accepted"), false));
      return;
    }
    current.admission = answer;
    for (const level of adopt) if (live(level)) level.epoch = current.epoch;
    // Every destination level the Router will not retain is issued now, in parallel.
    for (const target of answer.levels) {
      const address = uiRouteLevelFrameAddressV1(target);
      if ([...levels].some((level) => level.epoch === current.epoch && level.address === address))
        continue;
      // Every level of a promotion renders under B; A's content is never retained as B's.
      if (
        pending === undefined &&
        mounted.get(target.routeId) === address &&
        retained(target.routeId, address, current)
      )
        continue;
      issue(current, answer, target);
    }
    current.admitted.resolve(answer);
    checkComplete();
  };

  const begin = (
    url: UiDeliveryUrlV1,
    chain: Attempt["chain"],
    traversal: boolean,
    refresh: boolean,
    replace: boolean,
    promoted?: Promotion,
  ): void => {
    const selected = mount()!;
    const epoch = ++nextEpoch;
    // A newer attempt never waits for a promotion before its application: staging stops and
    // reopens A now, unapplied promotion levels retire below with the rest, and the promotion runs
    // again once the newest destination settled.
    const preempted = promotion;
    if (preempted !== undefined && preempted !== promoted && preempted.running) {
      preempted.running = false;
      preempted.controller?.abort();
      preempted.stage?.abort();
      preempted.stage = undefined;
    }
    // The destination's level addresses, computable here for levels without a search schema.
    const destination = new Map<string, string>();
    for (const level of chain) {
      if (level.render === "server" && !level.search)
        destination.set(level.routeId, levelAddress(level.routeId, level.params));
    }
    const adopt: Level[] = [];
    // Router re-renders a level only when its route or params change; a level that failed before
    // application under the same route and params is re-resolved against this attempt.
    const rerender = [...levels]
      .filter(
        (level) =>
          level.state === "failed" &&
          level.promotion === undefined &&
          chain.some(
            (next) =>
              next.routeId === level.routeId && sameParams(next.params, level.target.params),
          ),
      )
      .map((level) => level.routeId);
    for (const level of [...levels]) {
      // A promotion level renders another image: it is never adopted by a route of this one. A
      // location-sensitive level renders its issuing URL: another URL cannot adopt it.
      if (
        !refresh &&
        level.promotion === undefined &&
        level.state === "streaming" &&
        level.deliveryId !== undefined &&
        destination.get(level.routeId) === level.address &&
        (!locationSensitive(level.routeId) || sameUrl(level.admission.route, url))
      )
        adopt.push(level);
      else if (level.state === "complete" || level.state === "failed") levels.delete(level);
      else retire(level);
    }
    // A refresh or a retry of the location Router already presents needs no new presentation.
    const current: Attempt = {
      epoch,
      url,
      chain,
      traversal,
      refresh,
      basis: changes,
      replace,
      failed: false,
      document: false,
      admitted: deferred(),
      ...(promoted === undefined ? {} : { promotion: promoted }),
      presented: presentedUrl !== undefined && sameUrl(presentedUrl, url),
      receipt: false,
      receipted: false,
    };
    attempt = current;
    // A kept level still bound to its bootstrap-local address is re-resolved against this attempt,
    // which binds it to its host-validated address (its delivery is issued like any other).
    for (const [routeId, address] of mounted) {
      if (address.endsWith(BOOTSTRAP_LOCAL) && chain.some((level) => level.routeId === routeId))
        rerender.push(routeId);
    }
    for (const routeId of new Set(rerender)) native()?.rerender(routeId);
    const intent = {
      revision: 1 as const,
      kind: "navigation-intent" as const,
      epoch,
      url,
      adopt: adopt.map((level) => level.deliveryId!).sort(),
      ...(promoted === undefined ? {} : { promotion: promoted.request.cursor }),
    };
    void transport.navigateUi!(intent, selected.release).then(
      (answer) => admit(current, answer, adopt),
      (error: unknown) => admit(current, undefined, adopt, error),
    );
  };

  /** A Router level call: bind the current destination's delivery for this level. */
  const resolveLevel = async (
    request: Readonly<{ routeId: string; params: Readonly<Record<string, string>> }>,
  ): Promise<string> => {
    for (;;) {
      const current = attempt;
      const admission = current.admission ?? (await current.admitted.promise);
      if (current !== attempt) continue;
      if (admission === undefined || halted || current.document) return NEVER;
      const target = admission.levels.find((level) => level.routeId === request.routeId);
      if (target === undefined || !sameParams(target.params, request.params)) {
        if (
          current.chain.some(
            (level) =>
              level.routeId === request.routeId && sameParams(level.params, request.params),
          )
        ) {
          // Router renders a level of this destination that the host did not select: a refusal
          // before application, decided like a level fault.
          const error = new UiDeliveryProtocolErrorV1("identity", "navigation.levels");
          if (native()?.errorOwned(request.routeId) === true) throw error;
          toDocument(current, diagnosticOf(error, false));
          return NEVER;
        }
        return NEVER; // a preload, or a call for a destination already left
      }
      const address = uiRouteLevelFrameAddressV1(target);
      let level = [...levels].find(
        (candidate) =>
          candidate.epoch === current.epoch &&
          candidate.routeId === request.routeId &&
          candidate.address === address,
      );
      if (level === undefined) {
        if (mounted.get(request.routeId) === address && retained(request.routeId, address, current))
          return address;
        level = issue(current, admission, target);
      }
      if ((await level.first.promise) === "retired") continue;
      return address;
    }
  };

  /**
   * Bind a complete mounted level synchronously when a patch re-creates its native render. A live
   * dynamic's re-evaluation keeps its existing resolution path. Painted content can stay at the
   * presented URL while admission or a same-image refresh is pending without making its snapshot
   * fresh (`retained` still decides whether to issue a delivery). Search addresses need the host's
   * validated target, location-sensitive content belongs to its URL, and A never binds as B.
   */
  const residentLevel = (
    request: Parameters<ProjectUiNavigationPort["level"]>[0],
  ): string | undefined => {
    const current = attempt;
    if (halted || current.document) return undefined;
    if (
      request.firstRender === true &&
      !current.failed &&
      current.promotion === undefined &&
      presentedUrl !== undefined &&
      sameUrl(presentedUrl, current.url) &&
      !request.search &&
      current.chain.some(
        (level) =>
          level.routeId === request.routeId &&
          level.render === "server" &&
          !level.search &&
          sameParams(level.params, request.params),
      )
    ) {
      const address = levelAddress(request.routeId, request.params);
      const resident = content.get(address);
      if (
        mounted.get(request.routeId) === address &&
        resident?.state === "complete" &&
        (!locationSensitive(request.routeId) ||
          (resident.url !== undefined && sameUrl(resident.url, current.url)))
      )
        return address;
    }
    const admission = current.admission;
    if (admission === undefined) return undefined;
    const target = admission.levels.find((level) => level.routeId === request.routeId);
    if (target === undefined || !sameParams(target.params, request.params)) return undefined;
    const address = uiRouteLevelFrameAddressV1(target);
    const level = [...levels].find(
      (candidate) =>
        candidate.epoch === current.epoch &&
        candidate.routeId === request.routeId &&
        candidate.address === address,
    );
    // A's content is never retained as a promotion's B; a location level is never adopted for another URL.
    if (level === undefined) {
      return current.promotion === undefined &&
        mounted.get(request.routeId) === address &&
        retained(request.routeId, address, current)
        ? address
        : undefined;
    }
    return level.state === "complete" ? address : undefined;
  };

  /** The current attempt is still admitting, streaming, presenting or exchanging its receipt. */
  const busy = (): boolean => {
    const current = attempt;
    if (current.epoch === 0 || current.failed || halted) return false;
    if (
      current.admission === undefined ||
      !current.presented ||
      (current.receipt && !current.receipted)
    )
      return true;
    return [...levels].some(
      (level) =>
        level.epoch === current.epoch && (level.state === "issuing" || level.state === "streaming"),
    );
  };
  /** Same-image refresh of the current destination (coalesced refresh). */
  const refreshNow = (): boolean => {
    const chain = chainFor(attempt.url);
    if (chain === null) return false;
    begin(attempt.url, chain, false, true, true);
    return true;
  };
  /**
   * Run the coalesced refresh once the current attempt settled and one of its destination levels
   * shows completed content older than a change observed since: a level Router kept, one that
   * completed before the change, or a refresh retired before it applied. A level without completed
   * content (failed or errored) is not owed; its own attempt policy applies.
   *
   * At most one owed refresh per change count: a refresh that failed at the current count leaves
   * older content in place (the failing level's), and draining again would re-run the same failing
   * refresh without end. The next change owes a new one.
   */
  const drainOwed = (): void => {
    const admission = attempt.admission;
    if (!active() || busy()) return;
    // A waiting promotion goes first: it re-renders every level of the destination at B's snapshot,
    // which already includes every change observed before it. Before the failed-refresh stop below:
    // a promotion attempt is itself a refresh, and a failed one must not stall a waiting promotion.
    if (promotion !== undefined) {
      startPromotion();
      return;
    }
    if (admission === undefined) return;
    if (attempt.refresh && attempt.failed && attempt.basis === changes) return;
    const owed = admission.levels.some((target) => {
      const resident = content.get(uiRouteLevelFrameAddressV1(target));
      return resident?.state === "complete" && resident.basis < changes;
    });
    if (owed) refreshNow();
  };

  /** Stage the waiting promotion, then stream its attempt at the current destination. */
  const startPromotion = (): void => {
    const pending = promotion;
    if (pending === undefined || pending.running || !active() || busy()) return;
    pending.running = true;
    const controller = new AbortController();
    pending.controller = controller;
    const preempted = (): boolean => controller.signal.aborted || promotion !== pending;
    void pending.request.stage(controller.signal).then(
      (stage) => {
        if (preempted()) {
          if (typeof stage === "object") stage.abort();
          drainOwed();
          return;
        }
        if (typeof stage !== "object") {
          endPromotion(pending, stage);
          return;
        }
        const chain = chainFor(attempt.url);
        if (chain === null) {
          stage.abort();
          endPromotion(pending, "reload");
          return;
        }
        pending.stage = stage;
        begin(attempt.url, chain, false, true, true, pending);
      },
      (error: unknown) => {
        if (preempted()) {
          drainOwed();
          return;
        }
        const selected = mount();
        if (selected !== undefined) report(selected.release, diagnosticOf(error, false));
        endPromotion(pending, "reload");
      },
    );
  };

  /**
   * A newer route intent after a promotion's application began. Fence the document
   * (operations and every delivery) without waiting for B, then load the newest destination as a
   * document on the image the host selects. No local rollback to A is claimed.
   */
  const handoff = (url: UiDeliveryUrlV1, replace: boolean, traversal: boolean): void => {
    const selected = mount();
    halted = true;
    options.halt();
    for (const level of [...levels]) retire(level);
    endPromotion(promotion, "handoff");
    void (async () => {
      let reserved: Readonly<{ url: UiDeliveryUrlV1 }>;
      try {
        if (
          selected === undefined ||
          transport.handoffUi === undefined ||
          options.handoff === undefined
        ) {
          throw new TypeError("UI promotion handoff is unavailable");
        }
        reserved = await transport.handoffUi(url, selected.release);
      } catch (error) {
        // Never silent: the plain document path loads the destination on the active release.
        if (selected !== undefined)
          report(selected.release, uiRecoveryUnavailableDiagnosticV1(error));
        if (traversal) options.documentReload();
        else options.documentNavigate(url, replace);
        return;
      }
      options.handoff!(reserved.url, replace, traversal);
    })();
  };

  /** The latest intent verdict, for `observeIntent`. */
  let lastIntent: "stream" | "document" | undefined;
  const decideIntent = (
    input: Parameters<ProjectUiNavigationPort["intent"]>[0],
  ): "stream" | "document" => {
    const chain = active() ? chainFor(input.url) : null;
    if (chain === null) {
      if (input.traversal) options.documentReload();
      else options.documentNavigate(input.url, input.replace);
      return "document";
    }
    // Hash-only, or the destination already being rendered: no server render. A destination
    // that was refused or whose level failed before application is navigated again.
    if (sameUrl(input.url, attempt.url) && !attempt.failed) return "stream";
    const current = attempt;
    if (
      current.promotion !== undefined &&
      promotion === current.promotion &&
      current.promotion.applied
    ) {
      handoff(input.url, input.replace, input.traversal);
      return "document";
    }
    begin(input.url, chain, input.traversal, false, input.replace);
    return "stream";
  };

  const port: ProjectUiNavigationPort = Object.freeze({
    intent(input: Parameters<ProjectUiNavigationPort["intent"]>[0]): "stream" | "document" {
      lastIntent = decideIntent(input);
      return lastIntent;
    },
    level(request: Parameters<ProjectUiNavigationPort["level"]>[0]): string | Promise<string> {
      if (attempt.epoch === 0) {
        // The adopted bootstrap document already shows this level; bind synchronously (no
        // pending beat during hydration). A search level's host-validated args are unknown here,
        // so its address is local: any later destination re-issues it and a refresh reloads.
        // Only a level Router renders counts as mounted content (`mounted`), never a bare call.
        return request.search
          ? `${uiRouteLevelFrameIdV1(request.routeId)}${BOOTSTRAP_LOCAL}`
          : levelAddress(request.routeId, request.params);
      }
      return residentLevel(request) ?? resolveLevel(request);
    },
    mounted(routeId: string, address: string): void {
      const key = `${routeId}\0${address}`;
      renders.set(key, (renders.get(key) ?? 0) + 1);
      mounted.set(routeId, address);
      // The bootstrap document's own levels arrived with its terminal witness.
      if (attempt.epoch === 0) content.set(address, { state: "complete", basis: 0 });
    },
    released(routeId: string, address: string): void {
      const key = `${routeId}\0${address}`;
      const live = (renders.get(key) ?? 0) - 1;
      if (live > 0) {
        renders.set(key, live);
        return;
      }
      renders.delete(key);
      if (mounted.get(routeId) === address) mounted.delete(routeId);
    },
    presented(url: UiDeliveryUrlV1): void {
      presentedUrl = url;
      if (sameUrl(url, attempt.url)) {
        attempt.presented = true;
        checkComplete();
        drainOwed();
      }
    },
    writeHistory(write: () => void): void {
      writing += 1;
      try {
        write();
      } finally {
        writing -= 1;
      }
    },
  });

  return Object.freeze({
    port,
    enable(bootstrap: UiConfirmedRouteV1): boolean {
      if (enabled || halted || native() === undefined) return false;
      enabled = true;
      confirmed = bootstrap;
      presentedUrl = bootstrap.url;
      attempt.url = bootstrap.url;
      // The bootstrap document's levels rendered its URL.
      for (const [address, resident] of content) {
        if (resident.url === undefined) content.set(address, { ...resident, url: bootstrap.url });
      }
      return true;
    },
    get active() {
      return active();
    },
    streamable(url: URL): boolean {
      return (
        active() &&
        chainFor({ pathname: url.pathname, search: url.search === "?" ? "" : url.search }) !== null
      );
    },
    get writingHistory() {
      return writing > 0;
    },
    get attemptOpen() {
      return busy() || promotion?.running === true;
    },
    observeIntent(go: () => void): "stream" | "document" | undefined {
      lastIntent = undefined;
      go();
      return lastIntent;
    },
    get confirmed() {
      return confirmed;
    },
    promote(request: ProjectUiPromotionRequest): Promise<ProjectUiPromotionOutcome> {
      if (!active()) return Promise.resolve("reload");
      // One promotion at a time: a waiting one is replaced by the newer release; a running one
      // keeps its course and the newer request is refused before application.
      if (promotion?.running === true) return Promise.resolve("retained");
      endPromotion(promotion, "superseded");
      return new Promise((resolve) => {
        promotion = { request, resolve, running: false, applied: false };
        startPromotion();
      });
    },
    refresh(): boolean {
      if (!active()) return false;
      changes += 1;
      // An attempt in flight is not restarted. Its levels requested from now on include this
      // change; once it settles, the owed refresh re-issues whatever is older. A running promotion
      // takes B's snapshot after its drain, so it covers this change too.
      if (busy() || promotion?.running === true) return true;
      return refreshNow();
    },
    dispose(): void {
      halted = true;
      for (const level of [...levels]) retire(level);
      endPromotion(promotion, "superseded");
    },
  });
}
