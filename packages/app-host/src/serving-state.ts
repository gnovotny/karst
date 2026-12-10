import { isProxy } from "node:util/types";
import { workCount } from "@karst/crypto/work";
import type { FsArtifactStore } from "./artifact-store.js";
import { releaseImageIdOfArtifact } from "./artifact-image.js";
import type { ArtifactPins, RouteEntry, VersionArtifact } from "./artifact.js";
import { isReleaseImageId, type ReleaseImageId } from "@karst/atlas";
import {
  admitSelectedArtifactForServing,
  isAdmittedSelectedArtifact,
  selectedArtifactExecutionSlotOf,
  snapshotVersionArtifactForServing,
  versionArtifactReadViewForServing,
  type AdmittedSelectedArtifact,
} from "./selected-artifact-admission.js";

function retainedArtifactOf(
  selected: AdmittedSelectedArtifact | undefined,
): VersionArtifact | undefined {
  return selected === undefined ? undefined : selectedArtifactExecutionSlotOf(selected)?.artifact;
}

/**
 * A live request's hold on a served version. The request resolves against
 * {@link artifact} for its whole lifetime — even if a newer version activates
 * mid-flight — and calls {@link release} exactly once when it finishes.
 * `release()` is idempotent: a double call is a harmless no-op.
 */
export interface PinnedVersion {
  /** Logical authored/publication coordinate. */
  readonly v: string;
  /** Exact verified executable image backing this pin. */
  readonly releaseImageId: ReleaseImageId;
  /** Immutable read view; each `nfProto` read returns detached bytes. */
  readonly artifact: VersionArtifact;
  readonly selected?: AdmittedSelectedArtifact;
  /**
   * The image `selected` was admitted for, when it is not `releaseImageId`: a server preview's
   * provisional key carries its candidate image's admission.
   */
  readonly selectedImageId?: ReleaseImageId;
  release(): void;
}

/** The image whose admission `pinned.selected` is: its own, or a provisional key's candidate's. */
export function selectedImageIdOf(
  pinned: Pick<PinnedVersion, "releaseImageId" | "selectedImageId">,
): ReleaseImageId {
  return pinned.selectedImageId ?? pinned.releaseImageId;
}

/** Store-read candidate whose side effects are installed only after width/reuse checks. */
export interface VersionMaterialization {
  readonly artifact: VersionArtifact;
  readonly releaseImageId: ReleaseImageId;
  /** Optional caller cache; ServingState re-admits when absent or mismatched. */
  readonly selected?: AdmittedSelectedArtifact;
  /**
   * The routes of the server NF record the image names. Pins compose them after
   * the image's module routes, so request admission reads the record's rows.
   */
  readonly interpretedRoutes?: readonly RouteEntry[];
  readonly materialize: (this: void) => Promise<void>;
}

interface CapturedVersionMaterialization {
  readonly artifact: VersionArtifact;
  readonly releaseImageId: ReleaseImageId;
  readonly selected?: unknown;
  readonly interpretedRoutes?: readonly RouteEntry[];
  readonly materialize: (this: void) => Promise<void>;
}

interface OwnedVersionMaterialization {
  readonly artifact: VersionArtifact;
  readonly artifactVersion: string;
  readonly releaseImageId: ReleaseImageId;
  readonly selected?: AdmittedSelectedArtifact;
  readonly interpretedRoutes: readonly RouteEntry[];
  readonly materialize: () => Promise<void>;
}

class VersionMaterializationError extends Error {
  readonly code = "KST_SERVER_MODULE_UNAVAILABLE" as const;
  readonly fault = "system" as const;
  readonly repair: {
    readonly id: "republish-version";
    readonly params: {
      readonly version: string;
      readonly reason: "activation-failed";
    };
  };

  constructor(version: string, detail: string) {
    super(`KST_SERVER_MODULE_UNAVAILABLE: server materialization unavailable: ${detail}`);
    this.name = "VersionMaterializationError";
    this.repair = {
      id: "republish-version",
      params: { version, reason: "activation-failed" },
    };
  }
}

function materializationError(version: string, detail: string): VersionMaterializationError {
  return new VersionMaterializationError(version, detail);
}

/**
 * Detach the adapter-owned record before admission or materialization can
 * yield. Values remain exact handles; only the record carrying them is copied.
 * Descriptor reads ensure ownership never invokes adapter getters or Proxy
 * traps. The callable receives no adapter or artifact receiver authority.
 */
function ownVersionMaterialization(
  version: string,
  value: unknown,
): CapturedVersionMaterialization {
  if (typeof value !== "object" || value === null || isProxy(value)) {
    throw materializationError(version, "candidate is not an ordinary data record");
  }
  let prototype: object | null;
  let descriptors: PropertyDescriptorMap;
  try {
    prototype = Object.getPrototypeOf(value);
    descriptors = Object.getOwnPropertyDescriptors(value);
  } catch {
    throw materializationError(version, "candidate descriptors are unavailable");
  }
  if (prototype !== Object.prototype && prototype !== null) {
    throw materializationError(version, "candidate has a non-canonical prototype");
  }
  const keys = Reflect.ownKeys(descriptors);
  const expected = new Set([
    "artifact",
    "releaseImageId",
    "materialize",
    "selected",
    "interpretedRoutes",
  ]);
  if (
    keys.some((key) => typeof key !== "string" || !expected.has(key)) ||
    keys.length < 3 ||
    keys.length > 5 ||
    descriptors.artifact === undefined ||
    descriptors.releaseImageId === undefined ||
    descriptors.materialize === undefined
  ) {
    throw materializationError(version, "candidate fields are incomplete or not closed");
  }
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
      throw materializationError(version, "candidate fields must be enumerable own data");
    }
  }

  const artifact = descriptors.artifact.value;
  const releaseImageId = descriptors.releaseImageId.value;
  const materialize = descriptors.materialize.value;
  const selected = descriptors.selected?.value;
  const interpretedRoutes = descriptors.interpretedRoutes?.value;
  if (
    interpretedRoutes !== undefined &&
    (!Array.isArray(interpretedRoutes) ||
      isProxy(interpretedRoutes) ||
      !Object.isFrozen(interpretedRoutes))
  ) {
    throw materializationError(version, "candidate interpreted routes are not a frozen array");
  }
  if (
    typeof artifact !== "object" ||
    artifact === null ||
    isProxy(artifact) ||
    typeof materialize !== "function" ||
    isProxy(materialize) ||
    !isReleaseImageId(releaseImageId) ||
    (selected !== undefined &&
      (typeof selected !== "object" || selected === null || isProxy(selected)))
  ) {
    throw materializationError(version, "candidate fields have invalid values");
  }

  if (selected !== undefined) {
    let selectedPrototype: object | null;
    let selectedDescriptors: PropertyDescriptorMap;
    try {
      selectedPrototype = Object.getPrototypeOf(selected);
      selectedDescriptors = Object.getOwnPropertyDescriptors(selected);
    } catch {
      throw materializationError(version, "selected artifact descriptors are unavailable");
    }
    if (
      (selectedPrototype !== Object.prototype && selectedPrototype !== null) ||
      Reflect.ownKeys(selectedDescriptors).some(
        (key) => selectedDescriptors[key] === undefined || !("value" in selectedDescriptors[key]!),
      )
    ) {
      throw materializationError(version, "selected artifact is not an ordinary own-data record");
    }
  }

  return Object.freeze({
    artifact,
    releaseImageId,
    ...(selected === undefined ? {} : { selected }),
    ...(interpretedRoutes === undefined
      ? {}
      : { interpretedRoutes: interpretedRoutes as readonly RouteEntry[] }),
    materialize: materialize as (this: void) => Promise<void>,
  });
}

interface VersionSlot {
  readonly v: string;
  readonly releaseImageId: ReleaseImageId;
  /** Exact schema-closed executable bytes; never returned by ServingState. */
  readonly retainedArtifact: VersionArtifact;
  /** Deeply immutable read view with detached-on-read `nfProto` bytes. */
  readonly artifactView: VersionArtifact;
  readonly selected?: AdmittedSelectedArtifact;
  /** In-flight pins. Purely count-driven — no timers. */
  count: number;
}

/**
 * Materializing a new image whose RESULTING live set would
 * exceed width W is a coded refusal — a visible act, never a silent eviction
 * of an image carrying traffic. The bound applies before ordinary activation,
 * warming, and policy materialization.
 */
export class PinSetFullError extends Error {
  readonly code = "KST_PIN_SET_FULL" as const;
  readonly fault = "system" as const;
  constructor(width: number, resulting: readonly string[]) {
    super(
      `live-pin set full: resulting set {${resulting.join(", ")}} exceeds width ${width} — ` +
        `drain or release a hold first (KST_PIN_SET_FULL)`,
    );
    this.name = "PinSetFullError";
  }
}

/** Why {@link ServingState.pinImage} refused an exact `ReleaseImageId`. */
export type PinImageRefusalReason = "not-live" | "staged-invisible";

/**
 * `pinImage` refusal. Typed so callers (the bootstrap lifetime) can map it to a
 * coded "retired" outcome by matching {@link reason}, never by string-matching {@link message}.
 *
 *  - `"not-live"`: the exact image was never live, or has already retired.
 *  - `"staged-invisible"`: the image is a warmed same-v replacement not yet committed by
 *    {@link ServingState.setPolicyHolds} — `pinTo(v)` cannot see it either, and
 *    `pinImage` must not grant it earlier visibility just because its exact id is known.
 */
export class PinImageNotLiveError extends Error {
  readonly fault = "system" as const;
  readonly reason: PinImageRefusalReason;
  readonly releaseImageId: ReleaseImageId;
  constructor(releaseImageId: ReleaseImageId, reason: PinImageRefusalReason) {
    super(
      `ServingState.pinImage(${releaseImageId}): not pinnable (${reason}) — ` +
        (reason === "staged-invisible"
          ? "a staged same-v replacement, invisible until its policy commit"
          : "the exact image is not currently live"),
    );
    this.name = "PinImageNotLiveError";
    this.reason = reason;
    this.releaseImageId = releaseImageId;
  }
}

/**
 * Pin / swap / drain of served versions (contract test #8, host-side).
 *
 * A request {@link pin}s the current version and holds it for its whole
 * lifetime. {@link activate} loads the next version's artifact and flips the
 * *current* pointer so NEW pins land on it, while already-pinned prior versions
 * keep draining. A prior version {@link onRetire | retires} — its compartment
 * becomes disposable — the instant it is (a) no longer the
 * current pointer AND (b) at zero in-flight pins. Retirement is therefore
 * purely count-driven: no wall-clock, no timers, just a `Map<v, slot>` and a
 * current pointer.
 *
 * Two ordering decisions the contract leaves to the host, made explicit here:
 *
 *  1. `activate(v)` AWAITS the artifact load BEFORE flipping the pointer, so a
 *     request can never pin a version whose artifact isn't loaded. A failed
 *     load leaves the current pointer (and every in-flight pin) untouched.
 *
 *  2. A version that is at ZERO pins when it is swapped out retires
 *     SYNCHRONOUSLY, inside the `activate()` call that swapped it. (The
 *     alternative — deferring to the next release — is impossible: there is no
 *     release coming.) This is exactly what makes the re-entrant case work: an
 *     `activate(v3)` while v1 is still draining and v2 was never pinned retires
 *     v2 immediately and leaves v1 draining.
 */
export class ServingState {
  readonly #store: FsArtifactStore;
  readonly #tenantId: string;
  /** Every live executable generation, keyed by total image identity. */
  readonly #versions = new Map<ReleaseImageId, VersionSlot>();
  /** Latest prepared image for each logical version (pinTo/policy lookup). */
  readonly #imageByVersion = new Map<string, ReleaseImageId>();
  /** Same-v warm replacements remain invisible until a policy commit. */
  readonly #stagedByVersion = new Map<string, ReleaseImageId>();
  readonly #retireCbs: ((v: string, releaseImageId: ReleaseImageId) => void | Promise<void>)[] = [];
  readonly #retirements = new Map<
    ReleaseImageId,
    { readonly v: string; readonly task: Promise<void> }
  >();
  readonly #retirementFaults = new Map<string, unknown>();
  /** Any failed executable disposal stops all subsequent request/control acts. */
  #machineFault: unknown;
  readonly #stopCbs: ((fault: unknown) => void)[] = [];
  readonly #currentCbs: ((image: ReleaseImageId, prior: ReleaseImageId | null) => void)[] = [];
  /** Live-pin set: versions held live by the applied pin policy. */
  #policyHolds = new Set<ReleaseImageId>();
  /** Width W bounds every newly materialized live image. */
  readonly #width: number;
  readonly #artifactPins?: ArtifactPins;
  /**
   * Whether a live image's installed instance was retired under it (the host's executor: an
   * environment apply retires every generation but the serving image's). Such a slot is not
   * materialized: the next activation, warm or policy that names it materializes it again and
   * keeps the slot and its pins. Default: never.
   */
  readonly #retired: (image: ReleaseImageId) => boolean;
  #current: ReleaseImageId | null = null;
  /** Serial queue for {@link activate} — activation is a control-plane op, applied in call order. */
  #activating: Promise<void> = Promise.resolve();

  constructor(
    store: FsArtifactStore,
    tenantId: string,
    opts: {
      width?: number;
      artifactPins?: ArtifactPins;
      retired?: (image: ReleaseImageId) => boolean;
    } = {},
  ) {
    this.#store = store;
    this.#tenantId = tenantId;
    const width = opts.width ?? 4;
    // NaN would make every `size > width` comparison false and silently
    // disable enforcement — refuse anything but a positive integer.
    if (!Number.isInteger(width) || width < 1) {
      throw new Error(`ServingState: width must be a positive integer, got ${width}`);
    }
    this.#width = width;
    this.#artifactPins = opts.artifactPins;
    this.#retired = opts.retired ?? (() => false);
  }

  /**
   * A materializer produces the artifact that BACKS a newly-installed slot —
   * the host's version runs admission and loads the residue compartment, so
   * the admitted artifact and the installed instance are the same read
   * (shared by construction). Invoked ONLY inside the serial queue, and only
   * for versions not already live — a live instance is reused until
   * retirement. Default: the bare store read (unit-test convenience).
   */
  #defaultMaterialize = async (v: string): Promise<VersionMaterialization> => {
    const resolved = await this.#store.getImage(this.#tenantId, v);
    const selected =
      (resolved.artifact.serverOperations?.length ?? 0) === 0
        ? undefined
        : await admitSelectedArtifactForServing({
            artifact: resolved.artifact,
            authority: {
              releaseImageId: resolved.releaseImageId,
              ...(this.#artifactPins === undefined ? {} : { artifactPins: this.#artifactPins }),
            },
          });
    return Object.freeze({
      artifact: retainedArtifactOf(selected) ?? resolved.artifact,
      releaseImageId: resolved.releaseImageId,
      ...(selected === undefined ? {} : { selected }),
      materialize: async (): Promise<void> => {},
    });
  };

  async #ownMaterialization(version: string, value: unknown): Promise<OwnedVersionMaterialization> {
    // This synchronous capture must be the first use of the adapter result.
    // Selected-image admission (operations) or closed-data snapshotting
    // (non-operations) then detaches every artifact byte and verifies the
    // snapshot against ReleaseImageId before materialize can run.
    const captured = ownVersionMaterialization(version, value);
    const cachedSelected =
      isAdmittedSelectedArtifact(captured.selected) &&
      retainedArtifactOf(captured.selected) === captured.artifact &&
      captured.selected.releaseImageId === captured.releaseImageId
        ? captured.selected
        : undefined;
    let artifact: VersionArtifact;
    let selected: AdmittedSelectedArtifact | undefined = cachedSelected;
    if (cachedSelected !== undefined) {
      artifact = retainedArtifactOf(cachedSelected)!;
    } else {
      try {
        artifact = snapshotVersionArtifactForServing(captured.artifact);
      } catch {
        throw materializationError(version, "candidate artifact cannot be detached safely");
      }
      if ((artifact.serverOperations?.length ?? 0) > 0) {
        const admittedSelected = await admitSelectedArtifactForServing({
          artifact,
          authority: {
            releaseImageId: captured.releaseImageId,
            ...(this.#artifactPins === undefined ? {} : { artifactPins: this.#artifactPins }),
          },
        });
        const retained = retainedArtifactOf(admittedSelected);
        if (retained === undefined) {
          throw materializationError(
            version,
            "admitted candidate has no retained execution artifact",
          );
        }
        artifact = retained;
        selected = admittedSelected;
      } else {
        let recomputed: ReleaseImageId;
        try {
          recomputed = await releaseImageIdOfArtifact(artifact);
        } catch {
          throw materializationError(version, "candidate artifact identity cannot be recomputed");
        }
        if (recomputed !== captured.releaseImageId) {
          throw materializationError(
            version,
            "candidate artifact bytes disagree with its ReleaseImageId",
          );
        }
      }
    }
    if (typeof artifact.v !== "string") {
      throw materializationError(version, "candidate artifact version is malformed");
    }
    return Object.freeze({
      artifact,
      artifactVersion: artifact.v,
      releaseImageId: captured.releaseImageId,
      ...(selected === undefined ? {} : { selected }),
      interpretedRoutes: captured.interpretedRoutes ?? [],
      materialize: (): Promise<void> => Reflect.apply(captured.materialize, undefined, []),
    });
  }

  /**
   * Load version `v`'s artifact and make it the pointer for new pins; begin
   * draining whatever was current before. Awaits the load before flipping.
   *
   * Activation is a SERIAL control-plane operation: concurrent calls queue and
   * apply in CALL order (the last-called version ends up current, regardless of
   * whose artifact load resolves first), and a failed activation rejects its
   * caller without poisoning the queue for later calls. The reuse-vs-
   * materialize decision happens INSIDE the queue — a synchronous sweep that
   * retires `v` before this activation runs simply makes it materialize fresh
   * (never a hollow, residue-less slot).
   */
  activate(
    v: string,
    materialize?: (
      v: string,
      immediatePredecessor?: ReleaseImageId,
    ) => Promise<VersionMaterialization>,
  ): Promise<void> {
    const run = this.#activating.then(() =>
      this.#doActivate(v, materialize ?? this.#defaultMaterialize),
    );
    // A rejected activation surfaces to ITS caller (via `run`) but must not
    // poison the chain — the next activate starts from a resolved promise.
    this.#activating = run.catch(() => {});
    return run;
  }

  async #doActivate(
    v: string,
    prepare: (v: string, immediatePredecessor?: ReleaseImageId) => Promise<VersionMaterialization>,
  ): Promise<void> {
    this.#throwIfMachineStopped();
    await this.#waitForRetirement(v);
    // Read and verify IMAGE on every activation. A logical v can point at a new
    // ReleaseImageId after republish; v-only reuse would silently serve stale
    // bytes. Preparing is read/admission only — worker materialization remains
    // behind the positive width check below.
    const candidate = await this.#ownMaterialization(
      v,
      await prepare(v, this.#current ?? undefined),
    );
    const selected = candidate.selected;
    if (candidate.artifactVersion !== v) {
      throw materializationError(v, `candidate artifact names ${candidate.artifactVersion}`);
    }
    const image = candidate.releaseImageId;
    if (this.#versions.has(image)) {
      // Its instance was retired under it: materialized again, the slot and its pins kept.
      if (this.#retired(image)) await candidate.materialize();
    } else {
      const outgoing = this.#current === null ? undefined : this.#versions.get(this.#current);
      const replacesIdleCurrent =
        outgoing !== undefined &&
        outgoing.count === 0 &&
        !this.#policyHolds.has(outgoing.releaseImageId);
      const resultingSize = this.#versions.size + 1 - (replacesIdleCurrent ? 1 : 0);
      if (resultingSize > this.#width) {
        throw new PinSetFullError(
          this.#width,
          [...this.#versions.values()].map((slot) => slot.v).concat(v),
        );
      }
      // The read view is computed before materialization: an in-place interpreted update commits
      // as materialization's last step, after which nothing may fail before the flip.
      const artifactView = versionArtifactReadViewForServing(
        candidate.artifact,
        candidate.interpretedRoutes,
      );
      await candidate.materialize();
      this.#versions.set(image, {
        v,
        releaseImageId: image,
        retainedArtifact: candidate.artifact,
        artifactView,
        ...(selected === undefined ? {} : { selected }),
        count: 0,
      });
    }
    // pinTo(v) follows the committed policy image. A same-v ordinary
    // activation may make a different image current for default traffic, but
    // must not silently redirect an existing policy hold to that replacement.
    if (this.#policyImageFor(v) === undefined) {
      this.#imageByVersion.set(v, image);
    }
    const prior = this.#current;
    if (prior !== null && prior !== image) {
      // How often a publication finds work pinned to the outgoing image
      // (calls, UI frames and bootstrap pins alike), i.e. how often a drain would have to wait.
      const pinned = this.#versions.get(prior)?.count ?? 0;
      workCount("server-host.publication.image-switch");
      workCount("server-host.publication.prior-in-flight-pins", pinned);
      if (pinned > 0) workCount("server-host.publication.drain-needed");
    }
    this.#current = image;
    try {
      for (const cb of this.#currentCbs) cb(image, prior);
    } finally {
      // The version we just left begins draining; retire it now if already idle.
      if (prior !== null && prior !== image) {
        await this.#maybeRetire(prior);
      }
    }
  }

  /**
   * Run `act` in the control-plane queue of {@link activate}: after every activation, warm and
   * policy called before it and before every one called after, so the current image and its
   * generation are not replaced while it runs. A rejection is its caller's and does not poison
   * the queue.
   */
  serialized<T>(act: () => Promise<T>): Promise<T> {
    const run = this.#activating.then(() => {
      this.#throwIfMachineStopped();
      return act();
    });
    this.#activating = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  /** Take a hold on the current version for the caller's request lifetime. */
  pin(): PinnedVersion {
    this.#throwIfMachineStopped();
    if (this.#current === null) {
      throw new Error("ServingState.pin(): no active version — call activate() first");
    }
    return this.#hold(this.#current, this.#versions.get(this.#current)!);
  }

  /**
   * Take a hold on a NON-current member of the live-pin set —
   * the policy/operator resolution path. Members only (policy-before-traffic):
   * the version must already be warmed into the set; this method never
   * materializes anything on the request path.
   */
  pinTo(v: string): PinnedVersion {
    this.#throwIfMachineStopped();
    const image = this.#imageByVersion.get(v);
    const slot = image === undefined ? undefined : this.#versions.get(image);
    if (slot === undefined) {
      throw new Error(
        `ServingState.pinTo(${v}): not in the live-pin set — warm + hold before traffic`,
      );
    }
    return this.#hold(image!, slot);
  }

  /**
   * Take a hold on one EXACT executable image, not a logical version — the
   * bootstrap-retention and host-authorized successor-reload path. A lease minted against image A
   * must keep resolving against A even after a same-v republish moves `v`'s logical pointer (and
   * `pinTo(v)`) onto a different image; `pinImage` never follows `#imageByVersion`.
   *
   * Pinnable: any image `#versions` still holds AND that is not merely staged — i.e. exactly what
   * `pinTo`/`pin` can already reach by logical version (current, policy-held, or committed via
   * `#imageByVersion`), plus an exact predecessor image still draining after a same-v republish
   * moved the logical pointer elsewhere. NOT pinnable: an image `#versions` no longer holds
   * (already retired — drained to zero pins, unheld, and no longer current), or a staged same-v
   * replacement not yet committed by {@link setPolicyHolds} — `pinTo(v)` is blind to that image
   * too (policy-before-traffic invisibility), so `pinImage` must not silently grant
   * earlier access to it merely because its exact id is known.
   *
   * Like `pinTo`, it never materializes anything on the request path, so it needs no width check
   * of its own — the width bound governs only NEW materialization
   * (activate/warm/applyPolicy). Refuses {@link PinImageNotLiveError}.
   */
  pinImage(releaseImageId: ReleaseImageId): PinnedVersion {
    this.#throwIfMachineStopped();
    const slot = this.#versions.get(releaseImageId);
    if (slot === undefined) {
      throw new PinImageNotLiveError(releaseImageId, "not-live");
    }
    if (this.#stagedByVersion.get(slot.v) === releaseImageId) {
      throw new PinImageNotLiveError(releaseImageId, "staged-invisible");
    }
    return this.#hold(releaseImageId, slot);
  }

  #hold(image: ReleaseImageId, slot: VersionSlot): PinnedVersion {
    slot.count += 1;
    let released = false;
    return {
      v: slot.v,
      releaseImageId: image,
      artifact: slot.artifactView,
      ...(slot.selected === undefined ? {} : { selected: slot.selected }),
      release: (): void => {
        if (released) return; // idempotent — a second release is a no-op
        released = true;
        slot.count -= 1;
        void this.#maybeRetire(image).catch(() => {
          // Retirement faults are retained and synchronously refuse the next
          // control-plane act; request release has no throw channel.
        });
      },
    };
  }

  /**
   * Load `v`'s artifact into the live-pin set WITHOUT flipping the current
   * pointer — no traffic routes to it until a hold/pinTo says so. Control-plane:
   * rides the same serial queue as {@link activate}. Warming an already-live
   * version is a no-op (never width-refused). A NEW slot is width-bounded
   * (memory is priced per version instance × W) — refuses coded
   * {@link PinSetFullError} before touching the store.
   */
  warm(
    v: string,
    materialize?: (
      v: string,
      immediatePredecessor?: ReleaseImageId,
    ) => Promise<VersionMaterialization>,
  ): Promise<void> {
    const run = this.#activating.then(() =>
      this.#doWarm(v, materialize ?? this.#defaultMaterialize),
    );
    this.#activating = run.catch(() => {});
    return run;
  }

  async #doWarm(
    v: string,
    prepare: (v: string, immediatePredecessor?: ReleaseImageId) => Promise<VersionMaterialization>,
  ): Promise<void> {
    this.#throwIfMachineStopped();
    await this.#waitForRetirement(v);
    const candidate = await this.#ownMaterialization(
      v,
      await prepare(v, this.#current ?? undefined),
    );
    const selected = candidate.selected;
    if (candidate.artifactVersion !== v) {
      throw materializationError(v, `candidate artifact names ${candidate.artifactVersion}`);
    }
    const image = candidate.releaseImageId;
    if (this.#versions.has(image)) {
      if (this.#retired(image)) await candidate.materialize();
      if (!this.#imageByVersion.has(v)) this.#imageByVersion.set(v, image);
      return;
    }
    // Width BEFORE materialization — a refused warm must not have loaded a
    // compartment nothing can ever dispose.
    if (this.#versions.size + 1 > this.#width) {
      throw new PinSetFullError(
        this.#width,
        [...this.#versions.values()].map((slot) => slot.v).concat(v),
      );
    }
    await candidate.materialize();
    this.#versions.set(image, {
      v,
      releaseImageId: image,
      retainedArtifact: candidate.artifact,
      artifactView: versionArtifactReadViewForServing(
        candidate.artifact,
        candidate.interpretedRoutes,
      ),
      ...(selected === undefined ? {} : { selected }),
      count: 0,
    });
    if (this.#imageByVersion.has(v)) this.#stagedByVersion.set(v, image);
    else this.#imageByVersion.set(v, image);
  }

  /**
   * THE transactional policy door: one queued act =
   * width pre-check on the RESULTING committed set (current ∪ still-draining
   * ∪ `vs`) → materialize missing members → commit holds + full idle sweep.
   *
   * - Runs entirely on the serial queue: overlapping applies serialize in
   *   call order and can never erase each other's committed holds.
   * - Refusal/failure at ANY point rolls back the members THIS apply staged
   *   (disposed via `onRetire`) and leaves the committed holds untouched —
   *   there is no restore step to race, because holds are only written at the
   *   final synchronous commit.
   * - Transient physical overshoot while replacing a full-width policy is
   *  accepted WITHIN the one serialized apply (pinned posture):
   *   the outgoing hold's slot coexists with the incoming member until the
   *   commit sweep retires it; the COMMITTED set is always ≤ W.
   */
  applyPolicy(
    vs: readonly string[],
    materialize?: (
      v: string,
      immediatePredecessor?: ReleaseImageId,
    ) => Promise<VersionMaterialization>,
  ): Promise<void> {
    const run = this.#activating.then(() =>
      this.#doApplyPolicy(vs, materialize ?? this.#defaultMaterialize),
    );
    this.#activating = run.catch(() => {});
    return run;
  }

  async #doApplyPolicy(
    vs: readonly string[],
    prepare: (v: string, immediatePredecessor?: ReleaseImageId) => Promise<VersionMaterialization>,
  ): Promise<void> {
    this.#throwIfMachineStopped();
    const requested = [...new Set(vs)];
    for (const v of requested) await this.#waitForRetirement(v);
    const immediatePredecessor = this.#current ?? undefined;
    const candidates = await Promise.all(
      requested.map(async (v) =>
        this.#ownMaterialization(v, await prepare(v, immediatePredecessor)),
      ),
    );
    for (let i = 0; i < candidates.length; i += 1) {
      const expected = requested[i]!;
      if (candidates[i]!.artifactVersion !== expected) {
        throw materializationError(
          expected,
          `candidate artifact names ${candidates[i]!.artifactVersion}`,
        );
      }
    }
    const next = new Set(candidates.map(({ releaseImageId }) => releaseImageId));
    const resulting = new Set<ReleaseImageId>(next);
    if (this.#current !== null) resulting.add(this.#current);
    for (const [image, slot] of this.#versions) {
      if (slot.count > 0) resulting.add(image);
    }
    if (resulting.size > this.#width) {
      throw new PinSetFullError(
        this.#width,
        [...resulting].map(
          (image) =>
            this.#versions.get(image)?.v ??
            candidates.find((candidate) => candidate.releaseImageId === image)!.artifactVersion,
        ),
      );
    }
    const staged: ReleaseImageId[] = [];
    try {
      for (let index = 0; index < candidates.length; index += 1) {
        const candidate = candidates[index]!;
        const image = candidate.releaseImageId;
        const v = candidate.artifactVersion;
        if (!this.#versions.has(image)) {
          await candidate.materialize();
          this.#versions.set(image, {
            v,
            releaseImageId: image,
            retainedArtifact: candidate.artifact,
            artifactView: versionArtifactReadViewForServing(
              candidate.artifact,
              candidate.interpretedRoutes,
            ),
            ...(candidate.selected === undefined ? {} : { selected: candidate.selected }),
            count: 0,
          });
          staged.push(image);
        } else if (this.#retired(image)) {
          await candidate.materialize();
        }
      }
    } catch (err) {
      // Roll back exactly what THIS apply staged; holds were never touched.
      await Promise.all(staged.map((image) => this.#maybeRetire(image)));
      throw err;
    }
    // The exact-image lookup and policy holds become visible in one synchronous
    // commit. In particular, pinTo(v) cannot observe a same-v replacement while
    // a later candidate is still materializing.
    for (const candidate of candidates) {
      this.#imageByVersion.set(candidate.artifactVersion, candidate.releaseImageId);
      this.#stagedByVersion.delete(candidate.artifactVersion);
    }
    this.#policyHolds = next;
    for (const image of [...this.#versions.keys()]) {
      await this.#maybeRetire(image);
    }
  }

  /** Is `v` a member of the live-pin set (current, draining, held, or warmed)? */
  isLive(v: string): boolean {
    return [...this.#versions.values()].some((slot) => slot.v === v);
  }

  /**
   * Pure width pre-check for a prospective hold set — the first leg of the
   * transactional apply (check → materialize → commit). Throws
   * {@link PinSetFullError}; touches NO state. Counts the same resulting set
   * {@link setPolicyHolds} enforces: current ∪ still-draining ∪ `vs`.
   */
  checkPolicyWidth(vs: readonly string[]): void {
    this.#throwIfMachineStopped();
    const resulting = new Set<string>(vs);
    if (this.#current !== null) resulting.add(this.#versions.get(this.#current)!.v);
    for (const slot of this.#versions.values()) {
      if (slot.count > 0) resulting.add(slot.v);
    }
    if (resulting.size > this.#width) {
      throw new PinSetFullError(this.#width, [...resulting]);
    }
  }

  /**
   * Atomically REPLACE the policy-hold set. All-or-nothing —
   * on any refusal the prior holds stand untouched:
   *
   *  - every member must already be warmed (policy-before-traffic);
   *  - the RESULTING live set — current ∪ still-draining ∪ new holds — must fit
   *    width W, else {@link PinSetFullError} (KST_PIN_SET_FULL).
   *
   * On success, EVERY idle unheld slot retires synchronously — the
   * idle teardown: an instance lives only while current, draining, or held.
   * A warm()ed slot is staging state WITHIN one transactional apply
   * (check → warm members → commit holds); any staging left over by a failed
   * or superseded apply is swept by the next successful commit — no unbounded
   * orphans. Disposal semantics unchanged: a hold defers retirement, it
   * never strengthens module-state lifetime beyond the warm instance.
   */
  setPolicyHolds(vs: readonly string[]): void {
    this.#throwIfMachineStopped();
    const next = new Set<ReleaseImageId>();
    for (const v of new Set(vs)) {
      const image = this.#stagedByVersion.get(v) ?? this.#imageByVersion.get(v);
      if (image === undefined || !this.#versions.has(image)) {
        throw new Error(
          `ServingState.setPolicyHolds(${v}): not warmed — warm() every member before it may hold`,
        );
      }
      next.add(image);
    }
    const resulting = new Set<ReleaseImageId>(next);
    if (this.#current !== null) resulting.add(this.#current);
    for (const [image, slot] of this.#versions) {
      if (slot.count > 0) resulting.add(image); // draining versions stay live regardless
    }
    if (resulting.size > this.#width) {
      throw new PinSetFullError(
        this.#width,
        [...resulting].map((image) => this.#versions.get(image)!.v),
      );
    }
    for (const v of new Set(vs)) {
      const staged = this.#stagedByVersion.get(v);
      if (staged === undefined) continue;
      this.#imageByVersion.set(v, staged);
      this.#stagedByVersion.delete(v);
    }
    this.#policyHolds = next;
    // Full idle sweep: anything now neither current, draining,
    // nor held retires — ex-holds and stale staging alike.
    for (const image of [...this.#versions.keys()]) {
      void this.#maybeRetire(image).catch(() => {
        // The retained coded fault stops the next control-plane act.
      });
    }
  }

  /** The live-pin set, classified: `{ current, draining…, policy }`. */
  liveSet(): {
    readonly current: string | null;
    readonly draining: readonly string[];
    readonly policy: readonly string[];
  } {
    const draining = [...this.#versions.entries()]
      .filter(([image]) => image !== this.#current && !this.#policyHolds.has(image))
      .map(([, slot]) => slot.v);
    return {
      current: this.#current === null ? null : this.#versions.get(this.#current)!.v,
      draining,
      policy: [...this.#policyHolds].map((image) => this.#versions.get(image)!.v),
    };
  }

  /**
   * Read-only views of the artifacts backing every version this state
   * currently holds (current, draining, policy-held, or warmed). Retained
   * executable bytes never leave the slot.
   */
  heldVersionArtifacts(): readonly VersionArtifact[] {
    return Object.freeze([...this.#versions.values()].map(({ artifactView }) => artifactView));
  }

  /** Safe artifact read view for the exact current image, without a fresh request pin. */
  currentArtifact(): VersionArtifact | null {
    return this.#current === null ? null : this.#versions.get(this.#current)!.artifactView;
  }

  /** Exact committed image selected for logical `v`, if it is live. */
  releaseImageIdFor(v: string): ReleaseImageId | undefined {
    const image = this.#imageByVersion.get(v);
    return image !== undefined && this.#versions.has(image) ? image : undefined;
  }

  /** In-flight pin count for `v` (0 for an unknown or already-retired version). */
  inflight(v: string): number {
    return [...this.#versions.values()]
      .filter((slot) => slot.v === v)
      .reduce((count, slot) => count + slot.count, 0);
  }

  /** Exact image currently selected for new pins. */
  currentReleaseImageId(): ReleaseImageId | null {
    return this.#current;
  }

  /** Retire every image after ingress has drained; used by process shutdown. */
  disposeAll(): Promise<void> {
    const run = this.#activating.then(async () => {
      this.#current = null;
      this.#policyHolds.clear();
      this.#stagedByVersion.clear();
      for (const image of [...this.#versions.keys()]) {
        await this.#maybeRetire(image);
      }
      while (this.#retirements.size > 0) {
        await Promise.all([...this.#retirements.values()].map(({ task }) => task));
      }
      this.#throwIfMachineStopped();
      if (this.#versions.size > 0) {
        throw Object.assign(new Error("serving shutdown retained in-flight images"), {
          code: "KST_SERVER_MODULE_UNAVAILABLE" as const,
          fault: "system" as const,
          repair: {
            id: "republish-version" as const,
            params: { version: "shutdown", reason: "worker-crashed" as const },
          },
        });
      }
      this.#imageByVersion.clear();
    });
    this.#activating = run.catch(() => {});
    return run;
  }

  /**
   * Register a retirement listener (fires once per version when it drains).
   * Late registration misses retires that already fired — subscribe before
   * the first activate that can swap a version out.
   */
  onRetire(cb: (v: string, releaseImageId: ReleaseImageId) => void | Promise<void>): void {
    this.#retireCbs.push(cb);
  }

  /**
   * Register a listener that runs in the turn an activation makes `image` current, with the image
   * that was current before (null for the first; it may be `image` itself): before any request can
   * pin `image` and before `prior` may retire. Late registration misses earlier activations.
   */
  onCurrent(cb: (image: ReleaseImageId, prior: ReleaseImageId | null) => void): void {
    this.#currentCbs.push(cb);
  }

  /**
   * Register a listener for the first failed disposal. From that call on every pin and control
   * act throws the fault, so this state serves nothing more. A drained request's release has no
   * other channel to report a failed disposal on.
   */
  onStop(cb: (fault: unknown) => void): void {
    this.#stopCbs.push(cb);
  }

  async #waitForRetirement(v: string): Promise<void> {
    this.#throwIfMachineStopped();
    await Promise.all(
      [...this.#retirements.values()]
        .filter((retirement) => retirement.v === v)
        .map((retirement) => retirement.task),
    );
    const fault = this.#retirementFaults.get(v);
    if (fault !== undefined) throw fault;
  }

  #throwIfMachineStopped(): void {
    if (this.#machineFault !== undefined) throw this.#machineFault;
  }

  #policyImageFor(v: string, excluding?: ReleaseImageId): ReleaseImageId | undefined {
    for (const image of this.#policyHolds) {
      if (image === excluding) continue;
      if (this.#versions.get(image)?.v === v) return image;
    }
    return undefined;
  }

  #remainingImageFor(v: string, excluding: ReleaseImageId): ReleaseImageId | undefined {
    const policyImage = this.#policyImageFor(v, excluding);
    if (policyImage !== undefined) return policyImage;
    if (
      this.#current !== null &&
      this.#current !== excluding &&
      this.#versions.get(this.#current)?.v === v
    ) {
      return this.#current;
    }
    const stagedImage = this.#stagedByVersion.get(v);
    if (
      stagedImage !== undefined &&
      stagedImage !== excluding &&
      this.#versions.get(stagedImage)?.v === v
    ) {
      return stagedImage;
    }
    return undefined;
  }

  /** Retire one exact image iff it is no longer current, held, or pinned. */
  async #maybeRetire(image: ReleaseImageId): Promise<void> {
    if (image === this.#current) return;
    if (this.#policyHolds.has(image)) return;
    const slot = this.#versions.get(image);
    if (slot === undefined || slot.count > 0) return; // gone, or still draining
    this.#versions.delete(image);
    if (this.#stagedByVersion.get(slot.v) === image) {
      this.#stagedByVersion.delete(slot.v);
    }
    if (this.#imageByVersion.get(slot.v) === image) {
      // Preserve the exact committed policy selection first. If no policy
      // image remains, keep the logical index on a live current/staged same-v
      // image; delete it only when the exact image generation was the last.
      const remainingImage = this.#remainingImageFor(slot.v, image);
      if (remainingImage === undefined) this.#imageByVersion.delete(slot.v);
      else this.#imageByVersion.set(slot.v, remainingImage);
    }
    const callbacks = this.#retireCbs.map((cb) => {
      try {
        return Promise.resolve(cb(slot.v, image));
      } catch (error) {
        return Promise.reject(error);
      }
    });
    const task = (async (): Promise<void> => {
      const results = await Promise.allSettled(callbacks);
      const errors = results.flatMap((result) =>
        result.status === "rejected" ? [result.reason] : [],
      );
      if (errors.length > 0) {
        const first = errors[0];
        const coded =
          typeof first === "object" &&
          first !== null &&
          typeof (first as { code?: unknown }).code === "string"
            ? first
            : Object.assign(new Error("server module retirement failed"), {
                code: "KST_SERVER_MODULE_UNAVAILABLE" as const,
                fault: "system" as const,
                repair: {
                  id: "republish-version" as const,
                  params: {
                    version: slot.v,
                    reason: "worker-crashed" as const,
                  },
                },
              });
        this.#retirementFaults.set(slot.v, coded);
        if (this.#machineFault === undefined) {
          this.#machineFault = coded;
          for (const cb of this.#stopCbs) cb(coded);
        }
      }
    })();
    this.#retirements.set(image, { v: slot.v, task });
    await task.finally(() => this.#retirements.delete(image));
    const fault = this.#retirementFaults.get(slot.v);
    if (fault !== undefined) throw fault;
  }
}
