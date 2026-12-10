import { BROWSER_IMAGE_BASE, BROWSER_REPLAY_ROOT, STARTER_NAME } from "./browser-layout.js";
import { KARSTBOX_RUNTIME_LOCK, KARSTBOX_HANDOFF_CHANNEL } from "./browser-storage.js";

// The karstbox page's runtime lifecycle. It owns one
// supervisor, the one-tab lock, the crash restart policy, Reset, Export, the backup and the editor bridge's
// actions. Its collaborators are injected, so the state machine runs in unit tests without a
// browser; `page.js` wires the real ones.
//
// Screens (`state.screen`):
//   choosing      the offered starters (`starters`, `selected` preselected) and Open, which resets
//                 the origin's storage, records the choice and starts it; no opening shows it now
//   switching     a project exists and `?starter=` names another offered starter (`starter`, its
//                 offered row): Switch replaces the project with it, Keep my project starts the
//                 recorded one; nothing runs until one is chosen
//   starting      a runtime is booting (`stage` from the supervisor's stage events), until the
//                 project's first delivery outcome (`project-opening`), as the frame's editor
//                 reports it (`delivered`) or the control status reads it
//   running       the project is served in the preview frame, or held on its own code (a user
//                 fault the agent repairs from the editor); a system fault the control status
//                 reads afterwards still fails the start
//   other-tab     KST_BROWSER_RUNTIME_IN_OTHER_TAB: another tab holds the runtime; "Use here instead" asks it to release
//   waiting       this tab asked the owner to release and waits for the lock
//   moved         this tab released the runtime to another tab
//   failed        a start failed with a coded diagnostic, including a system-fault delivery hold
//                 before the project was ever served, or a project record that names no offered
//                 starter or cannot be read (nothing started); `repeated` when the failure screen
//                 before it had the same code. Its actions follow the cause (`launcherScreen`)
//   stopped       KST_BROWSER_RUNTIME_STOPPED (`reason`): a second unexpected exit within 10 minutes, a failed
//                 automatic restart, a teardown failure, or a site that no longer serves this tab's
//                 image; its actions follow the cause as on `failed`
//   reset-failed  Reset stopped the runtime but could not delete every store, now or in an
//                 earlier visit (the reset-pending marker, stores.js): Reset again or a backup; no
//                 start, which would boot a fresh history beside the old drafts
//   resetting     Reset is deleting the project
//
// Every operation that starts, stops or deletes runs on one queue, so no two overlap: nothing is
// deleted or backed up while a runtime of this tab is live, and a hand-off waits for the
// operation in progress.
import {
  diagnosticOf,
  otherTabRefusal,
  resetFailure,
  starterRefusal,
  stoppedRefusal,
} from "./codes.js";
import { failedModuleFetch } from "./exit-diagnostic.js";
import { imageFileUnavailable } from "./runtime-image.js";

export const RUNTIME_LOCK = KARSTBOX_RUNTIME_LOCK;
export const HANDOFF_CHANNEL = KARSTBOX_HANDOFF_CHANNEL;
/** A second unexpected exit within this window stops the runtime (KST_BROWSER_RUNTIME_STOPPED). */
export const CRASH_WINDOW_MS = 10 * 60_000;
/** How often a start reads the service process's control status until the project's first delivery outcome. */
export const DELIVERY_POLL_MS = 250;
/** How long a status read cut short waits for the exit that cut it. An exit slower than this fails the start. */
export const CUT_READ_EXIT_MS = 2_000;
/** How long a start reads through a closed control channel (`no-channel`) before it fails. */
export const CONTROL_REOPEN_MS = 60_000;
/** How long a start that read its status waits for the frame's document to load before it shows the frame anyway. */
export const FRAME_LOAD_WAIT_MS = 3_000;
const STDERR_LIMIT = 64 * 1024;
/** The service's replay control route (`PROJECT_REPLAY_PATH`, `@karst/chat/replay`), which takes a `load`. */
export const PROJECT_REPLAY_PATH = "/__karst/project/replay";
/**
 * The options of every replay file this runtime writes or loads: a showcase replay plays on past a
 * difference from its recording (Helm still marks it), so a visitor sees the whole replay.
 */
export const REPLAY_OPTIONS = Object.freeze({ onDivergence: "continue" });
/** The gateway's registered-client header (`PROJECT_BROWSER_CLIENT_HEADER`). */
const CLIENT_HEADER = "x-karst-project-client";

/** A control refusal for an authoring thread's death the service restarts from in itself. */
function restartsItself(answer) {
  return (
    answer.code === "KST_AUTHORING_STOPPED" &&
    (answer.reason === "stopped" || answer.reason === "restarting")
  );
}

/** The supervisor's KST_BROWSER_RUNTIME_SUPERVISOR_FAILED `teardown-failed`, or the failure it threw. */
function teardownDiagnostic(failure) {
  return failure === undefined
    ? Object.freeze({
        code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
        message:
          "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: browser runtime supervisor teardown-failed",
      })
    : diagnosticOf(failure);
}

function exactOrigin(value, name) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError(`page config ${name} must be an exact origin`);
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.origin !== value) {
    throw new TypeError(`page config ${name} must be an exact origin`);
  }
  return value;
}

/** The configuration's `starters`: `{ name, title, description }` each, in name order, each name once. */
function offeredStarters(starters) {
  if (!Array.isArray(starters) || starters.length === 0)
    throw new TypeError("page config starters must be a non-empty list");
  const offered = [];
  for (const entry of starters) {
    const { name, title, description } = entry ?? {};
    if (typeof name !== "string" || !STARTER_NAME.test(name))
      throw new TypeError("page config starters must each have a starter name");
    if (typeof title !== "string" || title === "" || typeof description !== "string")
      throw new TypeError(`page config starter ${name} must have a title and a description`);
    if (offered.length > 0 && !(offered.at(-1).name < name))
      throw new TypeError("page config starters must be in name order, each name once");
    offered.push(Object.freeze({ name, title, description }));
  }
  return Object.freeze(offered);
}

/**
 * The configuration's `replays`: `{ name, title, description, starter, turns, model, file, logo? }`
 * each, each name once, each `starter` one `offered` names; `file` is the scenario's site path
 * beneath `BROWSER_REPLAY_ROOT`, and `logo` its card's picture, an `.svg` path there.
 */
function offeredReplays(replays, offered) {
  if (!Array.isArray(replays)) throw new TypeError("page config replays must be a list");
  /** Whether `path` is a canonical site path beneath `BROWSER_REPLAY_ROOT` ending `extension`. */
  const replayPath = (path, extension) =>
    typeof path === "string" &&
    path.startsWith(BROWSER_REPLAY_ROOT) &&
    path.endsWith(extension) &&
    new URL(path, "https://site.invalid").pathname === path;
  const listed = [];
  for (const entry of replays) {
    const { name, title, description, starter, turns, model, file, logo } = entry ?? {};
    if (typeof name !== "string" || !STARTER_NAME.test(name))
      throw new TypeError("page config replays must each have a replay name");
    if (listed.some((replay) => replay.name === name))
      throw new TypeError(`page config replay ${name} is listed twice`);
    if (typeof title !== "string" || title === "" || typeof description !== "string")
      throw new TypeError(`page config replay ${name} must have a title and a description`);
    if (!offered.some((row) => row.name === starter))
      throw new TypeError(`page config replay ${name} must name an offered starter`);
    if (!Number.isSafeInteger(turns) || turns < 1)
      throw new TypeError(`page config replay ${name} must count its turns`);
    if (typeof model !== "string" || model === "")
      throw new TypeError(`page config replay ${name} must name its recorded model`);
    if (!replayPath(file, ".json"))
      throw new TypeError(
        `page config replay ${name} file must be a .json path beneath ${BROWSER_REPLAY_ROOT}`,
      );
    if (logo !== undefined && !replayPath(logo, ".svg"))
      throw new TypeError(
        `page config replay ${name} logo must be a .svg path beneath ${BROWSER_REPLAY_ROOT}`,
      );
    listed.push(
      Object.freeze({
        name,
        title,
        description,
        starter,
        turns,
        model,
        file,
        ...(logo === undefined ? {} : { logo }),
      }),
    );
  }
  return Object.freeze(listed);
}

/** The service's `isProjectExportRuntimeUrlV1`: canonical `https:`, no credentials or fragment, at most 2048 characters. */
function isRuntimeUrl(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) return false;
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.href === value &&
    url.protocol === "https:" &&
    url.username === "" &&
    url.password === "" &&
    url.hash === ""
  );
}

/**
 * The page configuration (`config.json` of the page build): the immutable image version, the preview origin, the
 * image base, the optional WISP network, the optional `runtimeUrl` (an export then depends on the
 * runtime-only `karst` archive at that `https:` URL instead of embedding it), the export's project
 * name, `debug` (local runs only: exposes the forced-exit hook tests use), the offered `starters`,
 * `defaultStarter` (what a new project opens without `?starter=`), an optional `forceStarter`
 * (dogfood's `--example`), both offered, `photoSearch` (the site has the photo route, and a start
 * asks it for a key; false when absent), the deploy's `sourceCommit`, which a backup's manifest
 * names, and the curated `replays` (`offeredReplays`; none when absent).
 */
export function parseKarstboxConfig(value, pageOrigin) {
  if (value === null || typeof value !== "object")
    throw new TypeError("page config must be an object");
  const {
    imageVersion,
    previewOrigin,
    imageBase = BROWSER_IMAGE_BASE,
    runtimeUrl,
    network,
    photoSearch = false,
    projectName = "karst",
    debug = false,
    originMode = "single",
    starters,
    defaultStarter,
    forceStarter,
    sourceCommit,
    replays = [],
  } = value;
  if (typeof imageVersion !== "string" || !/^[0-9a-f]{64}$/u.test(imageVersion)) {
    throw new TypeError("page config imageVersion must be an immutable image version");
  }
  exactOrigin(previewOrigin, "previewOrigin");
  if (originMode !== "single" && originMode !== "separate")
    throw new TypeError("page config originMode must be single or separate");
  if (originMode === "single" ? previewOrigin !== pageOrigin : previewOrigin === pageOrigin) {
    throw new TypeError(
      `page config previewOrigin must ${originMode === "single" ? "equal" : "differ from"} the page origin`,
    );
  }
  if (typeof imageBase !== "string" || !imageBase.startsWith("/") || !imageBase.endsWith("/")) {
    throw new TypeError("page config imageBase must be an absolute path ending in /");
  }
  if (runtimeUrl !== undefined && !isRuntimeUrl(runtimeUrl)) {
    throw new TypeError("page config runtimeUrl must be a canonical https: URL");
  }
  if (typeof projectName !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(projectName)) {
    throw new TypeError("page config projectName is invalid");
  }
  if (typeof debug !== "boolean") throw new TypeError("page config debug must be a boolean");
  if (typeof photoSearch !== "boolean")
    throw new TypeError("page config photoSearch must be a boolean");
  if (
    sourceCommit !== undefined &&
    !(typeof sourceCommit === "string" && /^[0-9a-f]{40}$/u.test(sourceCommit))
  )
    throw new TypeError("page config sourceCommit must be a git commit id");
  const offered = offeredStarters(starters);
  if (!offered.some((starter) => starter.name === defaultStarter))
    throw new TypeError("page config defaultStarter must name an offered starter");
  if (forceStarter !== undefined && !offered.some((starter) => starter.name === forceStarter))
    throw new TypeError("page config forceStarter must name an offered starter");
  const listed = offeredReplays(replays, offered);
  return Object.freeze({
    imageVersion,
    previewOrigin,
    originMode,
    imageBase,
    ...(runtimeUrl === undefined ? {} : { runtimeUrl }),
    ...(network === undefined ? {} : { network }),
    photoSearch,
    projectName,
    debug,
    starters: offered,
    replays: listed,
    defaultStarter,
    ...(forceStarter === undefined ? {} : { forceStarter }),
    ...(sourceCommit === undefined ? {} : { sourceCommit }),
  });
}

/** Whether the configuration offers starter `name`. */
export function offersStarter(config, name) {
  return config.starters.some((starter) => starter.name === name);
}

/**
 * The replay `name` the configuration lists and a load may open, or undefined: none while a starter
 * is forced, whose next opening would reset the replay's project back.
 */
export function listedReplay(config, name) {
  return config.forceStarter === undefined
    ? config.replays.find((replay) => replay.name === name)
    : undefined;
}

/**
 * What a visit opens, from the project record and the page's own inputs:
 *   record     the project record `{ starter, replay? }`, `{ error }` when it cannot be read, or null
 *   requested  the `?starter=` the page was opened with, read once, or undefined
 * Answers one of
 *   { kind: "replace", starter, announce }  Reset, record `starter`, start it; `announce` when a
 *                                           project existed (`forceStarter` over another record)
 *   { kind: "refuse", error }               KST_BROWSER_RUNTIME_SUPERVISOR_FAILED `starter-unoffered` or
 *                                           `starter-record-unreadable`; nothing starts
 *   { kind: "offer", starter, asked }       ask before anything starts: keep the recorded
 *                                           `starter`, or switch to the offered `?starter=` `asked`
 *   { kind: "open", starter }               start the recorded starter
 * `forceStarter` wins over any record of another starter, and then `?starter=` is ignored; without
 * it, `?starter=` opens only where no record exists, and otherwise `defaultStarter` does. An
 * unoffered `?starter=` is ignored.
 */
export function openingDecision({ config, record, requested }) {
  const force = config.forceStarter;
  if (force !== undefined && record?.starter !== force)
    return Object.freeze({ kind: "replace", starter: force, announce: record !== null });
  // A forced starter leaves `?starter=` nothing to open or link.
  const asked =
    force === undefined && requested !== undefined && offersStarter(config, requested)
      ? requested
      : undefined;
  if (record === null)
    return Object.freeze({
      kind: "replace",
      starter: asked ?? config.defaultStarter,
      announce: false,
    });
  if (record.error !== undefined) return Object.freeze({ kind: "refuse", error: record.error });
  if (!offersStarter(config, record.starter)) {
    return Object.freeze({
      kind: "refuse",
      error: starterRefusal(
        "starter-unoffered",
        `the project was opened from starter ${record.starter}, which this image does not offer`,
      ),
    });
  }
  return asked !== undefined && asked !== record.starter
    ? Object.freeze({ kind: "offer", starter: record.starter, asked })
    : Object.freeze({ kind: "open", starter: record.starter });
}

/**
 * The restart policy: the first unexpected exit restarts; another within `windowMs` of the
 * previous one stops. `clear()` forgets the history (a manual restart or a reset).
 */
export function createCrashPolicy(windowMs = CRASH_WINDOW_MS) {
  let last;
  return Object.freeze({
    next(now) {
      const stop = last !== undefined && now - last < windowMs;
      last = now;
      return stop ? "stop" : "restart";
    },
    clear() {
      last = undefined;
    },
  });
}

/**
 * The one-tab lock over `locks` (`navigator.locks`). `tryAcquire()` takes it only if free;
 * `acquire()` waits for it; `release()` lets it go. The browser releases it when the document ends.
 */
export function createRuntimeLock(locks, name = RUNTIME_LOCK) {
  /** The granted acquisition: `done` ends it, `request` settles once the browser released it. */
  let current;
  const take = (options) =>
    new Promise((resolve, reject) => {
      const entry = { done: undefined, request: undefined };
      const held = new Promise((settle) => {
        entry.done = settle;
      });
      entry.request = locks.request(name, options, async (lock) => {
        if (lock === null) {
          resolve(false);
          return;
        }
        current = entry;
        resolve(true);
        await held;
      });
      entry.request.catch(reject);
    });
  return Object.freeze({
    get held() {
      return current !== undefined;
    },
    tryAcquire: () =>
      current !== undefined
        ? Promise.resolve(true)
        : take({ mode: "exclusive", ifAvailable: true }),
    acquire: () => (current !== undefined ? Promise.resolve(true) : take({ mode: "exclusive" })),
    async release() {
      const entry = current;
      current = undefined;
      entry?.done();
      await entry?.request?.catch(() => undefined);
    },
  });
}

/**
 * What a completed Reset reports: on the starting screen, and to the next editor, which hears the
 * replay a load opened.
 */
function resetReport(outcome, replay) {
  return {
    text: outcome.loginLost
      ? "The project was reset. The saved login could not be kept: sign in again."
      : "The project was reset.",
    editor: {
      action: "reset-done",
      loginLost: outcome.loginLost,
      ...(replay === undefined ? {} : { replay }),
    },
  };
}

/**
 * The lifecycle. Collaborators:
 *   config       parseKarstboxConfig's result
 *   supervisor   BrowserRuntimeSupervisor (start, stop, request, exportProject, teardownFailed, kill);
 *                `request` sends a load in place to the running service
 *   lock         createRuntimeLock(navigator.locks)
 *   channel      BroadcastChannel(HANDOFF_CHANNEL)-like: postMessage, addEventListener("message")
 *   stores       { waitForRelease(), resetPending(), reset(), readProject() -> { starter, replay? },
 *                writeProject({ starter, replay? }) } (stores.js over the real storage)
 *   replays      { scenario(file) -> the scenario }: fetches a listed replay's scenario file
 *   requestedStarter  the `?starter=` the page was opened with, or undefined
 *   storage      navigator.storage (persist, persisted)
 *   exporter     { archive(files) -> bytes, offer(bytes) } (export-project.js zip and download)
 *   backup       { build({ starter }) -> { name, bytes }, offer(name, bytes) } (project-backup.js)
 *   preview      { mount(route), loaded(), unmount(), home() }: the preview iframe for the
 *                supervisor's route; `loaded()` resolves at the mounted frame's first document
 *                load; `home()` moves the tab's address to `/`, where the next frame opens
 *   editor       { post(message) }: the bridge to the current preview window
 *   telemetry    { enabled(), set(enabled) }: the local opt-out preference (no backend)
 *   render       called with each new state
 *   reload       reloads the document (the only way to destroy a runtime whose teardown failed)
 *   imageReload  reloads the document after `imageReloadDelay`, for a start that failed because a
 *                file of its image did not answer; false when the tab's reloads for that are spent
 *   siteRetired  resolves true when the site no longer serves this page's build or its image (a
 *                redeploy), asked once a start failed
 *   now          milliseconds clock
 */
export class KarstboxLifecycle {
  #deps;
  #state = Object.freeze({ screen: "starting" });
  #queue = Promise.resolve();
  #crashes = createCrashPolicy();
  #generation = 0;
  /** `{ generation }` of the runtime this tab serves; undefined while none runs. */
  #running;
  /**
   * The site no longer serves this tab's image (`image-retired`): it was redeployed. Every file a
   * runtime fetches late answers 404 from now on, so only a reload, which loads the new build, runs.
   */
  #retired = false;
  #stderr = "";
  /** The service process's stdout tail, kept only in the local debug configuration. */
  #stdout = "";
  /**
   * Reports for the next editor that binds, by action: a restart, a finished reset, or an export
   * whose asking editor was gone. The running project shows them in Helm, never on the page.
   */
  #pendingReports = new Map();
  /** The start whose frame may still report its first delivery outcome: `{ show() }`. */
  #delivering;
  #waiting = false;
  /** The starter of the latest start, which the editor hears and plain Reset opens again. */
  #starter;
  /** The listed replay the latest start serves (its record names it and its file was written), which the editor hears. */
  #replay;
  /** The code of the failure screen shown last, until a project runs: a failure with the same code is `repeated`. */
  #failedCode;
  /** `?starter=`, until the first opening read it. */
  #requested;
  /** `?starter=` the first opening read while an earlier Reset was unfinished, for the Reset that finishes it. */
  #requestedAtReset;
  /** The `switching` screen's choice: the recorded starter and the opening's options it would start with. */
  #offer;

  constructor(deps) {
    this.#deps = deps;
    this.#requested = deps.requestedStarter;
    deps.channel.addEventListener("message", (event) => this.#onChannel(event?.data));
  }

  get state() {
    return this.#state;
  }

  #show(next) {
    if (next.screen === "failed" || next.screen === "stopped") {
      const code =
        (next.screen === "stopped" ? next.cause : undefined)?.code ?? next.diagnostic?.code;
      // A failure screen shown again with a report keeps its own `repeated`; one that follows
      // another screen (a Try again's start) repeats when its code is the last failure's.
      const again = this.#state.screen !== "failed" && this.#state.screen !== "stopped";
      if (again && code !== undefined && code === this.#failedCode)
        next = { ...next, repeated: true };
      this.#failedCode = code;
    } else if (
      next.screen === "running" ||
      next.screen === "choosing" ||
      next.screen === "switching"
    ) {
      this.#failedCode = undefined;
    }
    this.#state = Object.freeze(next);
    this.#render();
  }

  #render() {
    try {
      this.#deps.render(this.#state);
    } catch {
      /* the view cannot stop the lifecycle */
    }
  }

  /**
   * Reports a Download app or backup `status` to the editor that asked (`reply`, Helm shows a
   * toast). Without one, a report on the running screen waits for the next editor, and on any
   * other screen `text` shows beside its actions.
   */
  #report(reply, status, text) {
    if (reply !== undefined && reply(status) !== false) return;
    if (this.#state.screen === "running" || text === undefined) {
      this.#pendingReports.set(status.action, status);
      return;
    }
    const { report: _report, ...state } = this.#state;
    this.#show({ ...state, report: text });
  }

  /** Serialize `operation` after every earlier one; returns its promise. */
  #run(operation) {
    const result = this.#queue.then(operation);
    this.#queue = result.catch(() => undefined);
    return result;
  }

  /** After the support check passed: take the runtime and start it, or show KST_BROWSER_RUNTIME_IN_OTHER_TAB. */
  async open() {
    if (!(await this.#deps.lock.tryAcquire())) {
      this.#show({ screen: "other-tab", diagnostic: otherTabRefusal() });
      return;
    }
    await this.#run(() => this.#open({}));
  }

  /** "Use here instead": ask the owning tab to release, wait for the lock, then start here. */
  async useHere() {
    if (this.#deps.lock.held || this.#waiting) return;
    this.#waiting = true;
    this.#show({ screen: "waiting" });
    try {
      this.#deps.channel.postMessage({ type: "release" });
      await this.#deps.lock.acquire();
    } finally {
      this.#waiting = false;
    }
    await this.#run(() => this.#open({}));
  }

  /**
   * Opens what the project record and the page's inputs decide (`openingDecision`): the recorded
   * starter, the picker, a refusal, or a new project. `options` go to the recorded starter's start.
   * Every start but Reset's passes here (boot, hand-off, restart), so none starts on what an
   * incomplete Reset left.
   */
  async #open(options) {
    // The starter of a start that ended; this opening decides the next one.
    this.#starter = undefined;
    this.#replay = undefined;
    const requested = this.#requested;
    this.#requested = undefined;
    this.#requestedAtReset = undefined;
    if (await this.#resetIncomplete()) {
      this.#requestedAtReset = requested;
      return;
    }
    let record;
    try {
      record = await this.#deps.stores.readProject();
    } catch (error) {
      record = { error };
    }
    const decision = openingDecision({ config: this.#deps.config, record, requested });
    if (decision.kind === "refuse") {
      this.#starter = undefined;
      this.#pendingReports.clear();
      this.#show({ screen: "failed", diagnostic: diagnosticOf(decision.error) });
    } else if (decision.kind === "replace") {
      await this.#replace(decision.starter, decision.announce);
    } else if (decision.kind === "offer") {
      this.#pendingReports.clear();
      this.#offer = { starter: decision.starter, replay: record.replay, options };
      this.#show({
        screen: "switching",
        starter: this.#deps.config.starters.find((offered) => offered.name === decision.asked),
      });
    } else {
      await this.#start({ ...options, starter: decision.starter, replay: record?.replay });
    }
  }

  /**
   * The `switching` screen's answer: `switch` replaces the project with the offered starter and
   * reports `reset-done`, `keep` starts the recorded one. On another screen it changes nothing.
   */
  answerSwitch(answer) {
    return this.#run(async () => {
      if (this.#state.screen !== "switching") return;
      const offer = this.#offer;
      this.#offer = undefined;
      if (answer === "switch") await this.#replace(this.#state.starter.name, true);
      else await this.#start({ ...offer.options, starter: offer.starter, replay: offer.replay });
    });
  }

  /** The picker's Open: Reset the origin's storage (A1), record `starter`, start it. */
  choose(starter) {
    if (!offersStarter(this.#deps.config, starter)) return Promise.resolve();
    return this.#run(async () => {
      if (this.#state.screen === "choosing") await this.#replace(starter, false);
    });
  }

  /**
   * The editor's switch: Reset, record `starter`, start it, and report `reset-done` as Reset does.
   * A starter the configuration does not offer, or any switch while a starter is forced (whose next
   * opening would reset the switched project back), changes nothing.
   */
  switchStarter(starter) {
    const { config } = this.#deps;
    if (config.forceStarter !== undefined || !offersStarter(config, starter))
      return Promise.resolve();
    return this.#run(() => this.#replace(starter, true));
  }

  /**
   * The editor's replay load (D6, D17): the listed replay `name` replaces the project as a switch
   * to its starter does, and the record names the replay, so every start writes its scenario. With
   * `backup`, a backup is built and offered first; when it fails the project starts again unchanged
   * and the next editor hears the failure, so nothing is deleted. The scenario is fetched before
   * anything stops: when it cannot be, `reply` (the asking editor) hears `replay-status` `failed`
   * and the project is left as it was. While a runtime runs and the record's starter is the
   * replay's, the running service loads it in place first (`#loadInPlace`). A replay the
   * configuration does not list, or any load while a starter is forced, changes nothing.
   * `confirmed`: the person answered the replacement's confirmation. `client`: the asking editor's
   * bound Helm client id.
   */
  loadReplay(name, backup, reply, { confirmed = false, client } = {}) {
    const replay = listedReplay(this.#deps.config, name);
    if (replay === undefined) return Promise.resolve();
    return this.#run(async () => {
      if (!this.#deps.lock.held) return;
      let scenario;
      try {
        scenario = await this.#deps.replays.scenario(replay.file);
      } catch (error) {
        const message = `the replay's scenario could not be fetched: ${diagnosticOf(error).message}`;
        this.#report(
          reply,
          { action: "replay-status", outcome: "failed", message },
          `Replay did not load: ${message}`,
        );
        return;
      }
      if (backup && !(await this.#backupBeforeLoad(reply))) return;
      const file = { scenario, options: REPLAY_OPTIONS };
      if (await this.#loadInPlace(replay, file, confirmed, client, reply)) return;
      await this.#replace(replay.starter, true, { name: replay.name, file });
    });
  }

  /**
   * The load in place (design §4): the running service resets the project and serves `replay`
   * without a reboot. Answers true when the pick ended here: `loaded` with the record written to
   * name the replay (R5: only now, so a refused load leaves no record that writes a replay file on
   * a project that was not reset), or `refused` `edited` without `confirmed`, which `reply` hears so
   * Helm asks first. Any other answer, a non-JSON one, a failed request, no running runtime, no
   * client, a record of another starter, or a record that could not be written after `loaded` (a
   * reload would replay the old replay on the reset project) answers false: the pick takes the
   * replace and reboot, which writes the record or fails loudly.
   */
  async #loadInPlace(replay, file, confirmed, client, reply) {
    if (this.#running === undefined || client === undefined) return false;
    let record;
    try {
      record = await this.#deps.stores.readProject();
    } catch {
      return false;
    }
    if (record?.starter !== replay.starter) return false;
    let status;
    let answer;
    try {
      const response = await this.#deps.supervisor.request(
        new Request(new URL(PROJECT_REPLAY_PATH, this.#deps.config.previewOrigin), {
          method: "POST",
          headers: { "content-type": "application/json", [CLIENT_HEADER]: client },
          body: JSON.stringify({ load: { file, confirmed } }),
        }),
      );
      status = response.status;
      answer = await response.json();
    } catch (error) {
      console.warn(`karst: replay ${replay.name} loads by restart: ${diagnosticOf(error).message}`);
      return false;
    }
    if (answer?.outcome === "refused" && answer.reason === "edited" && !confirmed) {
      reply?.({ action: "replay-status", outcome: "refused", reason: "edited" });
      return true;
    }
    if (status !== 200 || answer?.outcome !== "loaded") {
      const why = typeof answer?.message === "string" ? answer.message : `HTTP ${status}`;
      console.warn(`karst: replay ${replay.name} loads by restart: ${why}`);
      return false;
    }
    try {
      await this.#deps.stores.writeProject({ starter: replay.starter, replay: replay.name });
    } catch (error) {
      console.warn(
        `karst: replay ${replay.name} loads by restart: the project record was not written: ${diagnosticOf(error).message}`,
      );
      return false;
    }
    this.#replay = replay.name;
    // As a replaced project: the tab's address moves to `/`; Helm moves the app there.
    this.#deps.preview.home();
    reply?.({ action: "replay-status", outcome: "loaded", replay: replay.name });
    return true;
  }

  /**
   * A load's backup: stops a running project, builds and offers the backup. Answers true when it
   * was downloaded; otherwise the project started again (or its screen shows why it could not
   * stop, and `reply` hears it) and false.
   */
  async #backupBeforeLoad(reply) {
    const running = this.#running !== undefined;
    if (running && !(await this.#stopForBackup(reply))) return false;
    const status = await this.#buildBackup();
    if (status.outcome === "downloaded") return true;
    const text = `Backup failed: ${status.message}; the replay did not load.`;
    if (!running) {
      this.#report(undefined, status, text);
      return false;
    }
    await this.#open({ report: { text, editor: status } });
    if (this.#state.screen !== "running") this.#report(undefined, status, text);
    return false;
  }

  /** Whether an earlier Reset did not complete; then the reset-failed screen shows and nothing starts. */
  async #resetIncomplete() {
    // An earlier Reset that did not complete (in this tab, another, or before a reload): no runtime
    // starts on what is left.
    if (!(await this.#deps.stores.resetPending().catch(() => true))) return false;
    this.#show({
      screen: "reset-failed",
      diagnostic: diagnosticOf(
        resetFailure("earlier reset", new Error("a previous Reset did not complete; reset again")),
      ),
    });
    return true;
  }

  #onChannel(data) {
    if (data?.type !== "release" || !this.#deps.lock.held) return;
    void this.#run(() => this.#handOff());
  }

  /**
   * The owner's half of the hand-off: stop the runtime completely (the runtime and the folder
   * handler close before `stop()` returns), release the lock, show "Moved to another tab". The new
   * tab starts only after it holds the lock, and waits for the store locks before it boots. A
   * failed teardown reloads this tab instead, which ends the old client before the lock is free.
   */
  async #handOff() {
    if (!this.#deps.lock.held) return;
    this.#starter = undefined;
    const failure = await this.#stopRuntime();
    if (failure !== undefined || this.#deps.supervisor.teardownFailed) {
      // Part of the old client may still hold the stores; the new tab must not open them. Unloading
      // this document ends its Workers and releases the lock, and the other tab starts then.
      this.#deps.reload();
      return;
    }
    await this.#deps.lock.release();
    this.#show({ screen: "moved" });
  }

  /**
   * Starts `starter`, the recorded one. `report`, when given, is what this start follows: its `text`
   * shows on the starting screens and its `editor` message reaches the next editor once the runtime
   * runs. `retried` marks the one start again after a failed module fetch. `replay` names the
   * record's replay; `loaded`, a load's own `{ name, file }`, is its replay file already fetched.
   */
  async #start({ starter, replay, loaded, afterCrash = false, report, retried = false }) {
    // A new runtime's editor hears only what this start follows.
    this.#pendingReports.clear();
    this.#starter = starter;
    this.#replay = undefined;
    if (this.#deps.supervisor.teardownFailed) {
      this.#show({
        screen: "stopped",
        diagnostic: stoppedRefusal("teardown-failed"),
        teardownFailed: true,
      });
      return;
    }
    const text = report?.text === undefined ? {} : { report: report.text };
    this.#show({ screen: "starting", ...text });
    try {
      await this.#deps.stores.waitForRelease();
    } catch (error) {
      await this.#startFailed(error, afterCrash);
      return;
    }
    const { config } = this.#deps;
    // `/workspace` is memory, so every start of a replay's project writes its scenario again.
    let replayFile;
    if (loaded === undefined) replayFile = await this.#replayFile(replay, starter);
    else {
      replayFile = loaded.file;
      this.#replay = loaded.name;
    }
    const generation = ++this.#generation;
    this.#stderr = "";
    this.#stdout = "";
    // The frame mounts once the preview route exists, while the service is still opening: its
    // document loads and waits for serving in place. It shows (the running screen) at its own first
    // delivery report, or at the control status's below once its document loaded, whichever comes
    // first; the start removes it when it fails.
    let frame;
    let starting = true;
    let shown = false;
    let frameShown;
    const showing = new Promise((resolve) => {
      frameShown = resolve;
    });
    const delivering = Object.freeze({
      show: () => {
        if (this.#delivering !== delivering || frame?.mounted !== true) return;
        shown = true;
        this.#show({ screen: "running" });
        frameShown();
      },
    });
    this.#delivering = delivering;
    // Past this, a report no longer changes the screen: the start failed, crashed or runs.
    const settled = () => {
      if (this.#delivering === delivering) this.#delivering = undefined;
    };
    // The frame's editor can ask for its reports before `start` resolves; a failed start drops them.
    if (report !== undefined) this.#pendingReports.set(report.editor.action, report.editor);
    const mountFrame = (route) => {
      if (frame !== undefined) return;
      try {
        this.#deps.preview.mount(route);
        frame = { mounted: true };
      } catch (error) {
        frame = { error };
      }
    };
    let result;
    try {
      result = await this.#deps.supervisor.start({
        starter,
        imageVersion: config.imageVersion,
        previewOrigin: config.previewOrigin,
        originMode: config.originMode,
        imageBase: config.imageBase,
        ...(config.network === undefined ? {} : { network: config.network }),
        photoSearch: config.photoSearch,
        ...(replayFile === undefined ? {} : { replay: replayFile }),
        onEvent: (event) => this.#onEvent(generation, event),
        onPreviewRouted: (route) => {
          if (starting && generation === this.#generation) mountFrame(route);
        },
      });
    } catch (error) {
      starting = false;
      settled();
      if (frame?.mounted) this.#deps.preview.unmount();
      // Under load Chrome cancels some module loads its Workers get from Cache Storage, and the
      // service process exits on the bin boundary's KST_PROJECT_HOST_OPERATION_FAILED, or on the
      // authoring Worker's KST_RUNTIME_OPERATION_FAILED when its entry is the module
      // (`failedModuleFetch`). A realm keeps a module that failed, so only new Workers fetch it
      // again: the start runs once more, as Retry would. A second such failure shows.
      if (
        !shown &&
        !retried &&
        error?.params?.reason === "process-exit" &&
        failedModuleFetch(this.#stderr)
      ) {
        console.warn(
          `karst: start again after a failed module fetch: ${diagnosticOf(error, this.#stderr).message}`,
        );
        await this.#start({ starter, replay, loaded, afterCrash, report, retried: true });
        return;
      }
      // The frame showed before `control:`, so to the person the project was running: an exit now is
      // an unexpected exit, not a refused start. `start` has closed the runtime.
      if (shown && error?.params?.reason === "process-exit") {
        await this.#restartAfterExit(diagnosticOf(error, this.#stderr));
        return;
      }
      // Right after a redeploy the page config and the image's files can come from different
      // Worker versions. A reload reads both again; a restart in this document would keep its
      // config and any failed module import.
      if (!afterCrash && imageFileUnavailable(error) && this.#deps.imageReload()) return;
      await this.#startFailed(error, afterCrash);
      return;
    }
    starting = false;
    this.#running = { generation };
    mountFrame(result);
    if (frame.error !== undefined) {
      // The runtime runs but cannot be shown: stop it, then report the mount failure.
      settled();
      await this.#stopRuntime();
      await this.#startFailed(frame.error, afterCrash);
      return;
    }
    result.exited.then(
      (exit) => this.#exited(generation, exit, undefined),
      (error) => this.#exited(generation, undefined, error),
    );
    // The service process's ready line only means its service listens. Booting ends at the
    // project's first delivery outcome, so a project that can never be served fails with its code
    // instead of waiting. The control status still decides a failed start after the frame showed.
    if (!shown) this.#show({ screen: "starting", stage: "project-opening", ...text });
    const outcome = await this.#firstDelivery(result.exited);
    // An exit while opening is a crash; `#crashed` runs next on the queue.
    if (outcome.kind === "exited") {
      settled();
      return;
    }
    if (outcome.kind === "failed") {
      settled();
      await this.#stopRuntime();
      await this.#startFailed(
        Object.assign(new Error(outcome.diagnostic.message), { code: outcome.diagnostic.code }),
        afterCrash,
      );
      return;
    }
    // A frame whose document has not run its shell paints without the app's color mode (white
    // in dark mode), so the status shows it only once its document loaded, or past a bound:
    // `load` waits on every subresource, and every operation queues behind the start.
    if (!shown) {
      const exited = result.exited.then(
        () => "exited",
        () => "exited",
      );
      let timer;
      const bound = new Promise((resolve) => {
        timer = setTimeout(resolve, FRAME_LOAD_WAIT_MS);
      });
      const waited = await Promise.race([this.#deps.preview.loaded(), showing, exited, bound]);
      clearTimeout(timer);
      if (waited === "exited") {
        settled();
        return;
      }
    }
    settled();
    if (!shown) this.#show({ screen: "running" });
  }

  /**
   * The replay file `{ scenario, options }` for a start of `starter` whose record names `name`, or
   * undefined. A replay a load could not open (`listedReplay`: unlisted, as after a redeploy dropped
   * it, or any while a starter is forced), one of another starter, or one whose scenario cannot be
   * fetched starts without it: the project runs, and the replay route refuses coded
   * (KST_MODEL_ROUTE_NOT_FOUND `no-replay`).
   */
  async #replayFile(name, starter) {
    if (name === undefined) return undefined;
    const replay = listedReplay(this.#deps.config, name);
    if (replay === undefined || replay.starter !== starter) return undefined;
    let scenario;
    try {
      scenario = await this.#deps.replays.scenario(replay.file);
    } catch (error) {
      console.warn(
        `karst: replay ${name} starts without its scenario: ${diagnosticOf(error).message}`,
      );
      return undefined;
    }
    this.#replay = name;
    return { scenario, options: REPLAY_OPTIONS };
  }

  /**
   * Read the service process's control status until the accepted head is served or held. A system-fault hold fails
   * the start; a user-fault hold runs, since the agent repairs the project's own code from the
   * editor. No accepted head (`none`) has nothing to serve. A coded control refusal fails too,
   * except an authoring thread's death the service restarts from (KST_AUTHORING_STOPPED `stopped` or
   * `restarting`): the reads go on, also cut ones while its control channel closes and opens
   * again, until the restarted service answers or the process exits. A closed channel
   * (`no-channel`) is that restart, seen first or not, for up to `CONTROL_REOPEN_MS`.
   */
  async #firstDelivery(exited) {
    let ended = false;
    let restarting = false;
    let closedSince;
    const exit = exited.then(
      () => {
        ended = true;
      },
      () => {
        ended = true;
      },
    );
    for (;;) {
      let answer;
      try {
        answer = await Promise.race([this.#deps.supervisor.inspect(), exit]);
      } catch (error) {
        if (ended) return Object.freeze({ kind: "exited" });
        return Object.freeze({ kind: "failed", diagnostic: diagnosticOf(error) });
      }
      if (ended) return Object.freeze({ kind: "exited" });
      const closed = answer?.ok === false && answer.reason === "no-channel";
      closedSince = closed ? (closedSince ?? Date.now()) : undefined;
      if (
        answer?.ok === false &&
        (restartsItself(answer) ||
          (closed && Date.now() - closedSince < CONTROL_REOPEN_MS) ||
          (restarting && answer.interrupted))
      ) {
        restarting = true;
      } else if (answer?.ok === false) {
        // An exit cuts the read before it settles here, so a cut read waits for it: the exit decides.
        if (answer.interrupted === true) {
          await Promise.race([
            exit,
            new Promise((resolve) => {
              setTimeout(resolve, CUT_READ_EXIT_MS);
            }),
          ]);
          if (ended) return Object.freeze({ kind: "exited" });
        }
        return Object.freeze({
          kind: "failed",
          diagnostic: Object.freeze({ code: answer.code, message: answer.message }),
        });
      } else {
        restarting = false;
      }
      const delivery = answer?.service === "running" ? answer.status?.delivery : undefined;
      if (delivery?.kind === "served" || delivery?.kind === "none")
        return Object.freeze({ kind: "running" });
      if (delivery?.kind === "held") {
        if (delivery.diagnostic.fault !== "system") return Object.freeze({ kind: "running" });
        // A system fault's own message is generic; its repair evidence names the cause.
        const evidence = delivery.diagnostic.repair?.params?.evidence;
        return Object.freeze({
          kind: "failed",
          diagnostic: Object.freeze({
            code: delivery.diagnostic.code,
            message:
              typeof evidence === "string" && evidence.length > 0
                ? `${delivery.diagnostic.message} (${evidence})`
                : delivery.diagnostic.message,
          }),
        });
      }
      await Promise.race([
        new Promise((resolve) => {
          setTimeout(resolve, DELIVERY_POLL_MS);
        }),
        exit,
      ]);
    }
  }

  #onEvent(generation, event) {
    if (generation !== this.#generation) return;
    if (event?.type === "stderr" && typeof event.text === "string") {
      this.#stderr = (this.#stderr + event.text).slice(-STDERR_LIMIT);
    } else if (
      event?.type === "stdout" &&
      typeof event.text === "string" &&
      this.#deps.config.debug
    ) {
      this.#stdout = (this.#stdout + event.text).slice(-STDERR_LIMIT);
    } else if (event?.type === "stage" && this.#state.screen === "starting") {
      this.#show({ ...this.#state, stage: event.stage });
    } else if (event?.type === "exit") {
      // The service is gone: a report from its dying frame does not show that frame.
      this.#delivering = undefined;
    } else if (event?.type === "image-retired") {
      // Marked now, so a start that fails before the queue reaches the stop shows it too.
      this.#retired = true;
      void this.#run(() => this.#imageRetired(generation));
    }
  }

  /** Stops the running runtime whose image the site no longer serves: KST_BROWSER_RUNTIME_STOPPED `site-updated`. */
  async #imageRetired(generation) {
    if (this.#running?.generation !== generation) return;
    const failure = await this.#stopRuntime();
    if (failure !== undefined || this.#deps.supervisor.teardownFailed) {
      this.#show({
        screen: "stopped",
        diagnostic: stoppedRefusal("teardown-failed"),
        cause: teardownDiagnostic(failure),
        teardownFailed: true,
      });
      return;
    }
    this.#pendingReports.clear();
    this.#show({ screen: "stopped", diagnostic: stoppedRefusal("site-updated") });
  }

  async #startFailed(error, afterCrash) {
    // The failure screen shows the failure; what the start followed no longer waits for an editor.
    this.#pendingReports.clear();
    const diagnostic = diagnosticOf(error, this.#stderr);
    // A later start reads the image's files from the page, outside the image Service Worker, and
    // the page build's files, so no report reaches it: the page asks the site once the start failed.
    if (!this.#retired && !this.#deps.supervisor.teardownFailed)
      this.#retired = await this.#deps.siteRetired().catch(() => false);
    if (this.#retired) {
      this.#show({
        screen: "stopped",
        diagnostic: stoppedRefusal("site-updated"),
        cause: diagnostic,
      });
    } else if (this.#deps.supervisor.teardownFailed) {
      this.#show({
        screen: "stopped",
        diagnostic: stoppedRefusal("teardown-failed"),
        cause: diagnostic,
        teardownFailed: true,
      });
    } else if (afterCrash) {
      this.#show({
        screen: "stopped",
        diagnostic: stoppedRefusal("restart-failed"),
        cause: diagnostic,
      });
    } else {
      this.#show({ screen: "failed", diagnostic });
    }
  }

  /** An exit of a runtime this tab did not stop. Stops of its own clear `#running` first. */
  #exited(generation, exit, error) {
    if (this.#running?.generation !== generation) return;
    void this.#run(() => this.#crashed(generation, exit, error));
  }

  async #crashed(generation, exit, error) {
    if (this.#running?.generation !== generation) return;
    this.#running = undefined;
    this.#deps.preview.unmount();
    // The supervisor closes the runtime on every service process exit; wait for that teardown to finish.
    const teardown = await this.#deps.supervisor.stop().then(
      () => undefined,
      (failure) => failure,
    );
    const cause =
      error !== undefined || teardown !== undefined
        ? diagnosticOf(error ?? teardown)
        : diagnosticOf(
            new Error(`The service process exited (${exit?.reason}, exit ${exit?.exitCode})`, {
              cause: exit,
            }),
            this.#stderr,
          );
    if (error !== undefined || teardown !== undefined || this.#deps.supervisor.teardownFailed) {
      // `exited` rejects, or `stop()` throws, only when the supervisor could not close its client.
      this.#show({
        screen: "stopped",
        diagnostic: stoppedRefusal("teardown-failed"),
        cause,
        teardownFailed: this.#deps.supervisor.teardownFailed,
      });
      return;
    }
    await this.#restartAfterExit(cause);
  }

  /** The restart policy's answer to an unexpected exit, once its runtime is closed. */
  async #restartAfterExit(cause) {
    if (this.#crashes.next(this.#deps.now()) === "stop") {
      this.#show({ screen: "stopped", diagnostic: stoppedRefusal("repeated-exit"), cause });
      return;
    }
    await this.#open({
      afterCrash: true,
      report: {
        text: "The runtime stopped unexpectedly and was restarted.",
        editor: { action: "restarted", crashed: true },
      },
    });
  }

  /** Stop the runtime this tab serves, if any; returns the teardown failure, if any. */
  async #stopRuntime() {
    this.#running = undefined;
    this.#deps.preview.unmount();
    try {
      await this.#deps.supervisor.stop();
      return undefined;
    } catch (error) {
      return error;
    }
  }

  /** Restart, from the editor or a screen. After a failed teardown only a reload can clear the client. */
  restart() {
    return this.#run(() => this.#restart());
  }

  async #restart() {
    // After a failed Reset only Reset and a backup are offered, from the page and the editor alike.
    if (!this.#deps.lock.held || this.#state.screen === "reset-failed") return;
    if (this.#deps.supervisor.teardownFailed || this.#retired) {
      this.#deps.reload();
      return;
    }
    const failure = await this.#stopRuntime();
    if (failure !== undefined || this.#deps.supervisor.teardownFailed) {
      this.#show({
        screen: "stopped",
        diagnostic: stoppedRefusal("teardown-failed"),
        cause: teardownDiagnostic(failure),
        teardownFailed: true,
      });
      return;
    }
    this.#crashes.clear();
    await this.#open({ report: { editor: { action: "restarted", crashed: false } } });
  }

  /**
   * Reset (decision 7): stop, delete the project's stores except the kept login files, and start the
   * project's starter fresh: the latest start's, else the recorded one. Without an offered one (R6's
   * refusal), an offered `?starter=` held for it, else `defaultStarter`.
   */
  reset() {
    return this.#run(() => this.#reset());
  }

  async #reset() {
    const asked = this.#requestedAtReset;
    this.#requestedAtReset = undefined;
    const starter = this.#starter ?? (await this.#recordedOffered());
    if (starter !== undefined) {
      await this.#replace(starter, true);
      return;
    }
    // An offered `?starter=` read while an earlier Reset was unfinished wins over the default (R2).
    await this.#replace(
      asked !== undefined && offersStarter(this.#deps.config, asked)
        ? asked
        : this.#deps.config.defaultStarter,
      true,
    );
  }

  /** The recorded starter when it can be read and is offered, else undefined. */
  async #recordedOffered() {
    try {
      const recorded = (await this.#deps.stores.readProject())?.starter;
      return recorded !== undefined && offersStarter(this.#deps.config, recorded)
        ? recorded
        : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Reset, then the record of `starter` and, for a load, of `loaded`'s replay `{ name, file }`
   * (its fetched replay file), then its start (R1, A1, A3). `announce` shows the Reset and reports
   * `reset-done` to the next editor, with the replay the record names, and opens the new project
   * at `/`: the old project's path may serve nothing in it. A first opening shows only its start,
   * at the address it was opened with. Reset deletes the record, so a plain Reset clears a replay.
   */
  async #replace(starter, announce, loaded) {
    const outcome = await this.#resetStores(announce ? "resetting" : "starting");
    if (outcome === undefined) return;
    if (announce) this.#deps.preview.home();
    const record = { starter, ...(loaded === undefined ? {} : { replay: loaded.name }) };
    try {
      await this.#deps.stores.writeProject(record);
    } catch (error) {
      this.#starter = undefined;
      await this.#startFailed(error, false);
      return;
    }
    await this.#start({
      starter,
      replay: record.replay,
      ...(loaded === undefined ? {} : { loaded }),
      ...(announce ? { report: resetReport(outcome, record.replay) } : {}),
    });
  }

  /**
   * Stops the runtime and deletes the project's stores, showing `screen` meanwhile. Returns Reset's
   * outcome, or undefined when it did not complete (its screen shows why).
   */
  async #resetStores(screen) {
    if (!this.#deps.lock.held) return undefined;
    this.#show({ screen });
    const failure = await this.#stopRuntime();
    if (failure !== undefined || this.#deps.supervisor.teardownFailed) {
      // Something of the old client may still be alive; delete nothing. A reload destroys it.
      this.#show({
        screen: "stopped",
        diagnostic: stoppedRefusal("teardown-failed"),
        cause: teardownDiagnostic(failure),
        teardownFailed: true,
        report: "Reset did not run: the runtime could not be stopped. Reload the page, then reset.",
      });
      return undefined;
    }
    let outcome;
    try {
      await this.#deps.stores.waitForRelease();
      outcome = await this.#deps.stores.reset();
    } catch (error) {
      this.#show({ screen: "reset-failed", diagnostic: diagnosticOf(error) });
      return undefined;
    }
    this.#crashes.clear();
    // The project begins again: a failure after it repeats nothing before it.
    this.#failedCode = undefined;
    return outcome;
  }

  /**
   * Download app (Helm's Settings): the running service process's eject, zipped and offered for
   * download. Only a running project exports; a stopped one reports `failed` and boots nothing.
   * `reply` is the asking editor's. `database` is the exported app's database (`sqlite` or
   * `postgres`); absent, the project's default.
   */
  exportProject(reply, database) {
    return this.#run(() => this.#export(reply, database));
  }

  async #export(reply, database) {
    const failed = (message) =>
      this.#report(reply, { action: "export-status", outcome: "failed", message });
    if (!this.#deps.lock.held || this.#running === undefined) {
      failed("the project is not running");
      return;
    }
    const { config } = this.#deps;
    try {
      const result = await this.#deps.supervisor.exportProject({
        name: config.projectName,
        ...(database === undefined ? {} : { database }),
        ...(config.runtimeUrl === undefined ? {} : { runtimeUrl: config.runtimeUrl }),
      });
      if (!result.ok) {
        failed(result.message);
        return;
      }
      this.#deps.exporter.offer(await this.#deps.exporter.archive(result.files));
      this.#report(reply, { action: "export-status", outcome: "downloaded" });
    } catch (error) {
      // A thrown export, zip or download reports its diagnostic rather than nothing.
      failed(diagnosticOf(error).message);
    }
  }

  /**
   * Download backup (the launcher's failure screens, Helm's Settings): every stored file of the
   * project, read from the browser's storage with no service process (`project-backup.js`). A
   * running project stops first, since its stores are held, and starts again after; its editor is
   * gone by then, so the report waits for the next one. `reply` is the asking editor's.
   */
  downloadBackup(reply) {
    return this.#run(() => this.#backup(reply));
  }

  async #backup(reply) {
    if (!this.#deps.lock.held) return;
    const running = this.#running !== undefined;
    if (running && !(await this.#stopForBackup(reply))) return;
    const status = await this.#buildBackup();
    const text =
      status.outcome === "downloaded" ? "Backup downloaded." : `Backup failed: ${status.message}`;
    if (!running) {
      this.#report(reply, status, text);
      return;
    }
    await this.#open({ report: { text, editor: status } });
    // A start that did not reach the running screen has no editor to hear the result: it shows.
    if (this.#state.screen !== "running") this.#report(undefined, status, text);
  }

  /**
   * Stops the running project for a backup, showing Backing up. Answers false when it could not be
   * stopped: then nothing is read, the stopped screen shows why and `reply` hears it.
   */
  async #stopForBackup(reply) {
    this.#show({ screen: "backing-up" });
    const failure = await this.#stopRuntime();
    if (failure === undefined && !this.#deps.supervisor.teardownFailed) return true;
    // As Reset: something of the old client may still be alive, so nothing is read.
    const text =
      "Backup did not run: the runtime could not be stopped. Reload the page, then download a backup.";
    this.#show({
      screen: "stopped",
      diagnostic: stoppedRefusal("teardown-failed"),
      cause: teardownDiagnostic(failure),
      teardownFailed: true,
      report: text,
    });
    reply?.({ action: "backup-status", outcome: "failed", message: text });
    return false;
  }

  /** Builds and offers the backup of the stopped project; answers its `backup-status`. */
  async #buildBackup() {
    try {
      await this.#deps.stores.waitForRelease();
      const starter = this.#starter ?? (await this.#recordedOffered()) ?? null;
      const archive = await this.#deps.backup.build({ starter });
      this.#deps.backup.offer(archive.name, archive.bytes);
      return { action: "backup-status", outcome: "downloaded" };
    } catch (error) {
      return { action: "backup-status", outcome: "failed", message: diagnosticOf(error).message };
    }
  }

  async #persist() {
    let persisted;
    try {
      persisted = (await this.#deps.storage.persist()) === true;
    } catch {
      persisted = false;
    }
    // Chrome decides without a prompt, by site engagement, so a first visit is usually refused and
    // the project stays evictable when the disk runs low. Helm's Settings warns until a grant.
    return persisted;
  }

  async #persisted() {
    try {
      return (await this.#deps.storage.persisted()) === true;
    } catch {
      return false;
    }
  }

  /**
   * An accepted editor bridge message (bridge.js has checked its origin and window); `client` is
   * the Helm client id the asking editor is bound to.
   */
  onEditorMessage(message, post = (reply) => this.#deps.editor.post(reply), client) {
    switch (message.action) {
      case "status":
        return (async () => {
          post({ action: "persist-status", persisted: await this.#persisted() });
          post({ action: "telemetry-status", enabled: this.#deps.telemetry.enabled() });
          // A forced starter is the only one offered: the editor can switch to nothing.
          const { config } = this.#deps;
          post({
            action: "starters",
            starters:
              config.forceStarter === undefined
                ? config.starters
                : config.starters.filter((offered) => offered.name === config.forceStarter),
            starter: this.#starter,
          });
          // The rows Helm's replays screen lists (the page keeps each scenario's `file`); none while
          // a starter is forced.
          post({
            action: "replays",
            replays:
              config.forceStarter === undefined
                ? config.replays.map(({ file: _file, ...row }) => row)
                : [],
            replay: this.#replay ?? null,
          });
          for (const [action, report] of this.#pendingReports) {
            if (post(report) !== false) this.#pendingReports.delete(action);
          }
        })();
      case "accepted":
        return this.#persist().then((persisted) => {
          post({ action: "persist-status", persisted });
        });
      case "telemetry":
        this.#deps.telemetry.set(message.enabled);
        post({ action: "telemetry-status", enabled: this.#deps.telemetry.enabled() });
        return Promise.resolve();
      case "export":
        return this.exportProject(post, message.database);
      case "backup":
        return this.downloadBackup(post);
      case "reset":
        return this.reset();
      case "switch":
        return this.switchStarter(message.starter);
      case "replay":
        return this.loadReplay(message.replay, message.backup, post, {
          confirmed: message.confirmed,
          client,
        });
      case "restart":
        return this.restart();
      case "delivered":
        // The current frame installed its release, or shows a refusal or a user-fault hold.
        this.#delivering?.show();
        return Promise.resolve();
      default:
        return Promise.resolve();
    }
  }

  /** Local debug configuration only: the current service process's output tails, for failure reports. */
  outputForTest() {
    if (!this.#deps.config.debug)
      throw new Error(
        "The service process output is exposed only in the local debug configuration",
      );
    return Object.freeze({ stdout: this.#stdout, stderr: this.#stderr });
  }

  /** Local debug configuration only: force the service process to exit, as a crash would. */
  crashForTest() {
    if (!this.#deps.config.debug)
      throw new Error("the forced exit exists only in the local debug configuration");
    return this.#deps.supervisor.kill();
  }
}
