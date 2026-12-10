import { isCanonicalId } from "@karst/crypto";
// Integration arm: T1B's production flags are minted only by the private
// evidence chains below. Shape-compatible objects and caller booleans cannot
// enter either WeakMap, so they cannot earn viaImage or viaChannel.
import { isDeepStrictEqual } from "node:util";

export const FALSE_PATHS = Object.freeze({
  sameManifestReboot: "same-manifest-reboot",
  missingImageActivation: "missing-image-activation",
  missingSuccessorChannel: "missing-successor-channel-installation",
});

export const COMPILED_BY = Object.freeze({
  clientCompiler: "clientInputForRevision+emitRevision",
});

// The loader carries successful signal-continuity reports on its diagnostic list.
export const REPORT_ONLY_PATCH_CODES = Object.freeze([
  "KST_SIGNAL_STATE_REINITIALIZED",
  "KST_SIGNAL_INSTALLATION_INCONSISTENT",
]);
export function blockingPatchDiagnostics(diagnostics) {
  return Array.isArray(diagnostics)
    ? diagnostics.filter((row) => !REPORT_ONLY_PATCH_CODES.includes(row?.code))
    : null;
}

/** Exact production objects T1B must observe before either flag can become true. */
export const PRODUCTION_OBSERVATION_ROSTER = Object.freeze([
  "initial client compiler publication",
  "successor client compiler publication",
  "ordered compiler revision identity",
  "VersionArtifact",
  "validated ReleaseImageId",
  "RevisionManifest.imageId",
  "RevisionManifest.projectId",
  "RevisionManifest.cold",
  "RevisionManifest.library",
  "RevisionManifest.deltas",
  "RevisionManifest sequence order",
  "FsArtifactStore publication",
  "ServerHost.activate",
  "GET status",
  "GET exact bytes",
  "GET immutable cache headers",
  "browser publisher/channel receipt",
  "applyPatch install result",
  "one-instance sentinel",
  "final DOM",
]);

export const IMAGE_ACTIVATION_RECEIPTS = Object.freeze([
  "initial client compiler publication",
  "VersionArtifact",
  "validated ReleaseImageId",
  "RevisionManifest.imageId",
  "RevisionManifest.projectId",
  "RevisionManifest.cold",
  "RevisionManifest.library",
  "FsArtifactStore publication",
  "ServerHost.activate",
  "GET status",
  "GET exact bytes",
  "GET immutable cache headers",
  "one-instance sentinel",
  "final DOM",
]);

export const SUCCESSOR_CHANNEL_RECEIPTS = Object.freeze([
  "successor client compiler publication",
  "ordered compiler revision identity",
  "RevisionManifest.deltas",
  "RevisionManifest sequence order",
  "browser publisher/channel receipt",
  "applyPatch install result",
  "one-instance sentinel",
  "final DOM",
]);

export const PRODUCTION_OBJECTS = Object.freeze({
  roster: PRODUCTION_OBSERVATION_ROSTER,
  viaImage: IMAGE_ACTIVATION_RECEIPTS,
  viaChannel: SUCCESSOR_CHANNEL_RECEIPTS,
});

export const INTEGRATION_UNREACHABLE_REF = "v1-solid-parity-tail T0B · D5";

function isNonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}

const INITIAL_COMPILER_EVIDENCE = new WeakMap();
const COMPILER_EVIDENCE = new WeakMap();
const IMAGE_EVIDENCE = new WeakMap();
const CHANNEL_EVIDENCE = new WeakMap();

function freezeRevision(revision) {
  if (revision == null || typeof revision !== "object") return null;
  const imageId =
    typeof revision.imageId === "string" && isCanonicalId("b3:", revision.imageId)
      ? revision.imageId
      : null;
  const projectId = isNonEmptyString(revision.projectId) ? revision.projectId : null;
  if (imageId === null && projectId === null) return null;
  return Object.freeze({ imageId, projectId });
}

function presentNamedReceipts(receipts, names) {
  if (receipts == null || typeof receipts !== "object") return Object.freeze([]);
  return Object.freeze(names.filter((name) => receipts[name] === name));
}

function own(value, key) {
  return value != null && typeof value === "object" && Object.hasOwn(value, key);
}

function failEvidence(message) {
  throw new Error(`production evidence refused: ${message}`);
}

function assert(condition, message) {
  if (!condition) failEvidence(message);
}

/** A project module ref at `/m/`; with `release`, a release library module at `/m/r/` too. */
function validRef(ref, { release = false } = {}) {
  if (
    ref == null ||
    typeof ref !== "object" ||
    !isNonEmptyString(ref.url) ||
    !isNonEmptyString(ref.hash) ||
    !isCanonicalId("b3:", ref.hash)
  )
    return false;
  const name = `${ref.hash.replace(":", "-")}.js`;
  return ref.url === `/m/${name}` || (release && ref.url === `/m/r/${name}`);
}

function artifactAssetMap(artifact) {
  assert(
    Array.isArray(artifact?.assets) && artifact.assets.length > 0,
    "VersionArtifact.assets missing",
  );
  const map = new Map();
  for (const asset of artifact.assets) {
    assert(asset != null && typeof asset === "object", "artifact asset is not an object");
    assert(isNonEmptyString(asset.path), "artifact asset path missing");
    assert(
      asset.contentType === "text/javascript",
      `artifact asset ${asset.path} is not JavaScript`,
    );
    assert(isNonEmptyString(asset.bytesBase64), `artifact asset ${asset.path} has no bytes`);
    assert(!map.has(asset.path), `duplicate artifact asset ${asset.path}`);
    map.set(asset.path, asset);
  }
  return map;
}

function assertArtifactRefs(artifact, refs, label) {
  const assets = artifactAssetMap(artifact);
  const paths = refs.map((ref) => {
    assert(validRef(ref, { release: true }), `${label} carries an invalid module ref`);
    return ref.url.slice(1);
  });
  assert(new Set(paths).size === paths.length, `${label} module refs are duplicated`);
  assert(
    assets.size === paths.length,
    `${label} artifact assets ${JSON.stringify([...assets.keys()])} do not equal manifest refs ${JSON.stringify(paths)}`,
  );
  for (const path of paths) assert(assets.has(path), `${label} artifact is missing ${path}`);
  return assets;
}

async function artifactStoreClass() {
  return (await import("../../../app-host/src/index.ts")).FsArtifactStore;
}

async function validateStoredArtifact(FsArtifactStore, store, tenantId, artifact, imageId, label) {
  let stored;
  try {
    stored = await FsArtifactStore.prototype.getImage.call(store, tenantId, artifact.v);
  } catch (error) {
    failEvidence(
      `${label} FsArtifactStore instance/read failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  assert(stored.releaseImageId === imageId, `${label} on-disk ReleaseImageId mismatch`);
  assertPersistedArtifact(stored.artifact, artifact, `${label} on-disk`);
}

function assertPersistedArtifact(actual, captured, label) {
  assert(actual.tenantId === captured.tenantId, `${label} artifact tenant mismatch`);
  assert(actual.v === captured.v, `${label} artifact version mismatch`);
  const capturedAssets = artifactAssetMap(captured);
  const actualAssets = artifactAssetMap(actual);
  assert(capturedAssets.size === actualAssets.size, `${label} artifact asset count mismatch`);
  for (const [path, asset] of capturedAssets) {
    assert(
      isDeepStrictEqual(actualAssets.get(path), asset),
      `${label} artifact asset ${path} differs`,
    );
  }
}

/**
 * Witness the ordered direct-client compiler publications consumed by the
 * differential. Final project admission is proved by project-service tests;
 * this lane owns emitted module, artifact-store, host, and browser behavior.
 */
export async function validateClientCompilerProductionEvidence(input) {
  assert(input != null && typeof input === "object", "client compiler trace missing");
  assert(
    input.store != null &&
      Object.getPrototypeOf(input.store)?.constructor?.name === "FsArtifactStore",
    "actual FsArtifactStore instance missing",
  );
  const FsArtifactStore = await artifactStoreClass();
  const { store, tenantId, artifact, storeImageId, manifest, compilerProjectId } = input;
  assert(store instanceof FsArtifactStore, "actual FsArtifactStore instance missing");
  assert(isNonEmptyString(tenantId), "publisher tenant missing");
  assert(artifact != null && typeof artifact === "object", "VersionArtifact missing");
  assert(artifact.tenantId === tenantId, "VersionArtifact tenant mismatch");
  assert(isNonEmptyString(artifact.v), "VersionArtifact version missing");
  assert(
    typeof storeImageId === "string" && isCanonicalId("b3:", storeImageId),
    "FsArtifactStore id invalid",
  );
  assert(
    typeof manifest?.imageId === "string" && isCanonicalId("b3:", manifest.imageId),
    "manifest imageId invalid",
  );
  assert(isNonEmptyString(manifest?.projectId), "manifest project identity missing");
  assert(
    isNonEmptyString(compilerProjectId) && manifest.projectId === compilerProjectId,
    "manifest project identity differs from compiler input",
  );
  await validateStoredArtifact(
    FsArtifactStore,
    store,
    tenantId,
    artifact,
    storeImageId,
    input.stage ?? "compiled",
  );

  if (input.stage === "initial") {
    assert(validRef(manifest?.cold), "initial manifest cold ref invalid");
    assert(
      Array.isArray(manifest?.library) && manifest.library.length > 0,
      "initial manifest library missing",
    );
    assert(!own(manifest, "deltas"), "initial compiled manifest is not cold");
    assert(!own(manifest, "predecessorImageId"), "initial compiled manifest has a predecessor");
    const initialAssets = assertArtifactRefs(
      artifact,
      [...manifest.library, manifest.cold],
      "initial",
    );
    const token = Object.freeze({ kind: "karst-initial-client-compiler-evidence" });
    INITIAL_COMPILER_EVIDENCE.set(
      token,
      Object.freeze({
        store,
        tenantId,
        initialArtifact: artifact,
        initialImageId: manifest.imageId,
        initialStoreImageId: storeImageId,
        initialManifest: manifest,
        initialAssets,
      }),
    );
    return token;
  }

  assert(input.stage === "successor", "client compiler evidence stage missing");
  const initial = INITIAL_COMPILER_EVIDENCE.get(input.initialEvidence);
  assert(initial !== undefined, "initial client compiler evidence token is not private evidence");
  assert(initial.store === store, "successor used a different artifact store");
  assert(initial.tenantId === tenantId, "successor publisher tenant changed");
  assert(
    manifest.projectId !== initial.initialManifest.projectId,
    "accepted project revision identity did not move",
  );
  assert(artifact.v !== initial.initialArtifact.v, "successor artifact version did not move");
  assert(
    storeImageId !== initial.initialStoreImageId,
    "successor served ReleaseImageId did not move",
  );
  assert(manifest.imageId !== initial.initialImageId, "successor client image did not move");
  assert(validRef(manifest?.cold), "successor manifest cold ref invalid");
  assert(
    Array.isArray(manifest?.library) && manifest.library.length > 0,
    "successor manifest library missing",
  );
  assert(
    Array.isArray(manifest?.deltas) && manifest.deltas.length > 0,
    "successor manifest deltas missing",
  );
  assert(
    manifest.predecessorImageId === initial.initialManifest.imageId,
    "successor predecessor is not the initial image",
  );
  assert(manifest.imageId !== manifest.predecessorImageId, "successor image did not advance");
  for (const delta of manifest.deltas) {
    assert(isNonEmptyString(delta?.slot), "successor delta slot missing");
    assert(validRef(delta), `successor delta ${delta?.slot ?? "<missing>"} ref invalid`);
  }
  const successorAssets = assertArtifactRefs(
    artifact,
    [...manifest.library, manifest.cold, ...manifest.deltas],
    "successor",
  );
  const successorDeltaAssets = new Map(
    manifest.deltas.map((delta) => [delta.url.slice(1), successorAssets.get(delta.url.slice(1))]),
  );
  const token = Object.freeze({ kind: "karst-client-compiler-production-evidence" });
  COMPILER_EVIDENCE.set(
    token,
    Object.freeze({
      tenantId,
      initialArtifact: initial.initialArtifact,
      successorArtifact: artifact,
      initialImageId: initial.initialImageId,
      successorImageId: manifest.imageId,
      initialStoreImageId: initial.initialStoreImageId,
      successorStoreImageId: storeImageId,
      initialManifest: initial.initialManifest,
      successorManifest: manifest,
      initialAssets: initial.initialAssets,
      successorAssets,
      successorDeltaAssets,
    }),
  );
  return token;
}

function responseMap(responses) {
  assert(Array.isArray(responses), "Chrome response trace missing");
  const map = new Map();
  for (const response of responses) {
    if (response != null && typeof response === "object" && isNonEmptyString(response.path)) {
      map.set(response.path, response);
    }
  }
  return map;
}

function assertChromeResponses(responses, assets, label) {
  const byPath = responseMap(responses);
  for (const [path, asset] of assets) {
    const response = byPath.get(`/${path}`);
    assert(response !== undefined, `Chrome did not fetch ${label} /${path}`);
    assert(response.status === 200, `${label} /${path} did not return 200`);
    assert(
      response.cacheControl === "public, max-age=31536000, immutable",
      `${label} /${path} did not carry immutable cache control`,
    );
    assert(
      response.bodyBase64 === asset.bytesBase64,
      `${label} /${path} bytes differ from VersionArtifact`,
    );
  }
}

async function serverHostClass() {
  return (await import("../../../app-host/src/index.ts")).ServerHost;
}

function playwrightMethod(page, name) {
  assert(page != null && typeof page === "object", "actual Playwright Page missing");
  const prototype = Object.getPrototypeOf(page);
  const method = prototype?.[name];
  assert(typeof method === "function", `Playwright Page.${name} missing`);
  return method;
}

async function pageEvaluate(page, fn, argument) {
  return playwrightMethod(page, "evaluate").call(page, fn, argument);
}

async function pageUrl(page) {
  return playwrightMethod(page, "url").call(page);
}

async function chromeFetchAssets(page, assets) {
  const refs = [...assets].map(([path]) => `/${path}`);
  return pageEvaluate(
    page,
    async (paths) =>
      Promise.all(
        paths.map(async (path) => {
          const response = await fetch(path, { cache: "no-store" });
          const bytes = new Uint8Array(await response.arrayBuffer());
          let binary = "";
          for (const byte of bytes) binary += String.fromCharCode(byte);
          return {
            path,
            status: response.status,
            cacheControl: response.headers.get("cache-control"),
            bodyBase64: btoa(binary),
          };
        }),
      ),
    refs,
  );
}

async function validateActiveHost(ServerHost, host, origin, expectedArtifact, label) {
  assert(host instanceof ServerHost, "actual ServerHost instance missing");
  let current;
  try {
    current = ServerHost.prototype.currentVersionArtifact.call(host);
  } catch (error) {
    failEvidence(
      `ServerHost instance read failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  assert(current?.v === expectedArtifact.v, `host did not select the ${label} artifact`);
  assertPersistedArtifact(current, expectedArtifact, `${label} host`);
  let health;
  try {
    health = await fetch(`${origin}/health`);
  } catch (error) {
    failEvidence(
      `${label} host health request failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  let body;
  try {
    body = await health.json();
  } catch {
    failEvidence(`${label} host health response was not JSON`);
  }
  assert(health.status === 200, `host health did not return 200 for ${label}`);
  assert(body?.serving === expectedArtifact.v, `host health did not report the ${label} version`);
  return Object.freeze({
    requestedVersion: expectedArtifact.v,
    currentVersion: current.v,
    healthStatus: health.status,
    healthServing: body.serving,
  });
}

/** Validate host activation plus the cold Chrome boot and mint viaImage evidence. */
export async function validateImageProductionEvidence(compilerToken, input) {
  const production = COMPILER_EVIDENCE.get(compilerToken);
  assert(production !== undefined, "client compiler evidence token is not private evidence");
  assert(input != null && typeof input === "object", "image delivery trace missing");
  const ServerHost = await serverHostClass();
  const activation = await validateActiveHost(
    ServerHost,
    input.host,
    input.origin,
    production.initialArtifact,
    "initial",
  );
  const url = await pageUrl(input.page);
  assert(new URL(url).origin === input.origin, "Playwright Page is not on the ServerHost origin");
  const responses = await chromeFetchAssets(input.page, production.initialAssets);
  assertChromeResponses(responses, production.initialAssets, "initial");
  const boot = await pageEvaluate(input.page, () => {
    const library = globalThis.__KARST_PRODUCTION_LIBRARY;
    library?.assertSingleReactiveInstance();
    return {
      revision: globalThis.__KARST_PRODUCTION_REVISION ?? null,
      sentinelBeforeBoot: globalThis.__KARST_SENTINEL_BEFORE_BOOT === true,
      singleInstanceAsserted: library != null,
      html: document.getElementById("root")?.innerHTML ?? "",
    };
  });
  assert(
    boot.revision?.imageId === production.initialManifest.imageId,
    "Chrome booted the wrong image",
  );
  assert(
    boot.revision?.projectId === production.initialManifest.projectId,
    "Chrome booted the wrong project",
  );
  assert(boot.sentinelBeforeBoot === true, "Solid sentinel was absent before boot");
  assert(boot.singleInstanceAsserted === true, "single Solid instance assertion did not run");
  assert(
    isNonEmptyString(boot.html) && boot.html.includes('id="task-list"'),
    "cold boot DOM missing",
  );
  assert(boot.html === input.expectedDom, "host-served cold DOM differs from the client arm");

  const channelSecret = globalThis.crypto.randomUUID();
  await pageEvaluate(
    input.page,
    ({ secret }) => {
      let state = Object.freeze({ settled: false });
      globalThis.__KARST_T1B_READ_CHANNEL = (candidate) => (candidate === secret ? state : null);
      globalThis.addEventListener(
        "karst:client-revision",
        // oxlint-disable-next-line typescript/no-misused-promises -- the listener catches its own failure into `state`
        async (event) => {
          const next = event.detail;
          const receipt = {
            type: event.type,
            received: true,
            receiver: "__KARST_APPLY_PATCH",
            imageId: next?.imageId ?? null,
            projectId: next?.projectId ?? null,
          };
          try {
            const applyResult = await globalThis.__KARST_APPLY_PATCH(next);
            state = Object.freeze({ settled: true, receipt, applyResult, error: null });
          } catch (error) {
            state = Object.freeze({
              settled: true,
              receipt,
              applyResult: null,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        },
        { once: true },
      );
    },
    { secret: channelSecret },
  );

  const token = Object.freeze({ kind: "karst-image-production-evidence" });
  IMAGE_EVIDENCE.set(
    token,
    Object.freeze({
      production,
      host: input.host,
      page: input.page,
      origin: input.origin,
      channelSecret,
      activation,
      boot,
      gets: Object.freeze(
        responses.map((response) =>
          Object.freeze({
            path: response.path,
            status: response.status,
            cacheControl: response.cacheControl,
            exactBytes: true,
          }),
        ),
      ),
    }),
  );
  return token;
}

/** Validate the page event receiver -> existing patch loader successor path. */
export async function validateChannelProductionEvidence(imageToken, input) {
  const image = IMAGE_EVIDENCE.get(imageToken);
  assert(image !== undefined, "image evidence token is not private evidence");
  const { production } = image;
  assert(input != null && typeof input === "object", "channel delivery trace missing");
  assert(
    input.host === image.host && input.page === image.page && input.origin === image.origin,
    "channel used a different host, page, or origin",
  );
  const ServerHost = await serverHostClass();
  const activation = await validateActiveHost(
    ServerHost,
    input.host,
    input.origin,
    production.successorArtifact,
    "successor",
  );
  if (input.waitForDelivery === true) {
    await playwrightMethod(input.page, "waitForFunction").call(
      input.page,
      ({ secret }) => globalThis.__KARST_T1B_READ_CHANNEL?.(secret)?.settled === true,
      { secret: image.channelSecret },
      { timeout: 30_000 },
    );
  }
  const result = await pageEvaluate(
    input.page,
    ({ secret }) => {
      const channel = globalThis.__KARST_T1B_READ_CHANNEL?.(secret) ?? null;
      const library = globalThis.__KARST_PRODUCTION_LIBRARY;
      if (channel?.settled === true && channel.error == null)
        library?.assertSingleReactiveInstance();
      return {
        channel,
        singleInstanceAsserted:
          channel?.settled === true && channel.error == null && library != null,
        finalDom: document.getElementById("root")?.innerHTML ?? "",
      };
    },
    { secret: image.channelSecret },
  );
  assert(result.channel?.settled === true, "browser channel event was not delivered");
  assert(result.channel.error === null, `browser channel failed: ${result.channel.error}`);
  const event = Object.freeze({ ...result.channel.receipt, dispatched: true });
  const applyResult = result.channel.applyResult;
  assert(event.type === "karst:client-revision", "browser channel event type mismatch");
  assert(event.received === true, "browser channel event was not received");
  assert(event.receiver === "__KARST_APPLY_PATCH", "page receiver did not invoke the patch loader");
  assert(
    event.imageId === production.successorManifest.imageId,
    "channel delivered the wrong successor image",
  );
  assert(
    event.projectId === production.successorManifest.projectId,
    "channel delivered the wrong successor project",
  );
  const landed = [...(applyResult?.landed ?? [])].sort();
  const expectedLanded = production.successorManifest.deltas.map((delta) => delta.slot).sort();
  assert(
    JSON.stringify(landed) === JSON.stringify(expectedLanded),
    "patch loader did not land every successor delta",
  );
  const blocking = blockingPatchDiagnostics(applyResult?.failed);
  assert(blocking !== null && blocking.length === 0, "patch loader reported a failure");
  assert(
    result.singleInstanceAsserted === true,
    "single Solid instance assertion did not hold after patch",
  );
  assert(
    isNonEmptyString(result.finalDom) && result.finalDom === input.expectedDom,
    "successor DOM differs from stock",
  );
  const responses = await chromeFetchAssets(input.page, production.successorDeltaAssets);
  assertChromeResponses(responses, production.successorDeltaAssets, "successor");

  const token = Object.freeze({ kind: "karst-channel-production-evidence" });
  CHANNEL_EVIDENCE.set(
    token,
    Object.freeze({
      image,
      activation,
      event,
      applyResult,
      finalDom: result.finalDom,
      gets: Object.freeze(
        responses.map((response) =>
          Object.freeze({
            path: response.path,
            status: response.status,
            cacheControl: response.cacheControl,
            exactBytes: true,
          }),
        ),
      ),
    }),
  );
  return token;
}

/** Same-manifest reboot is matching client/integration revision identity. */
export function observeSameManifestReboot(clientRevision, integrationRevision) {
  const client = freezeRevision(clientRevision);
  const integration = freezeRevision(integrationRevision);
  return (
    client !== null &&
    integration !== null &&
    isNonEmptyString(client.imageId) &&
    isNonEmptyString(integration.imageId) &&
    isNonEmptyString(client.projectId) &&
    client.imageId === integration.imageId &&
    client.projectId === integration.projectId
  );
}

/** Missing activation/channel is absence of the named receipts. */
export function observeMissingNamedReceipts(receipts, names) {
  return presentNamedReceipts(receipts, names).length !== names.length;
}

export function unreachableAccount(falsePaths) {
  const active = Object.values(FALSE_PATHS).filter((name) => falsePaths[name] === true);
  return Object.freeze({
    reason: active.join(" · "),
    ref: INTEGRATION_UNREACHABLE_REF,
  });
}

/** Derive the retained false paths and the two privately validated flags. */
export function evaluateProductionDelivery(observation = {}) {
  const sameManifestReboot = observeSameManifestReboot(
    observation.clientRevision,
    observation.integrationRevision,
  );
  const image = IMAGE_EVIDENCE.get(observation.imageEvidence);
  const channel = CHANNEL_EVIDENCE.get(observation.channelEvidence);
  const imageValid = image !== undefined;
  const channelValid = channel !== undefined && channel.image === image;
  const missingImageActivation = !imageValid;
  const missingSuccessorChannel = !channelValid;
  const falsePaths = Object.freeze({
    [FALSE_PATHS.sameManifestReboot]: sameManifestReboot,
    [FALSE_PATHS.missingImageActivation]: missingImageActivation,
    [FALSE_PATHS.missingSuccessorChannel]: missingSuccessorChannel,
  });

  return Object.freeze({
    viaImage: imageValid,
    viaChannel: channelValid,
    falsePaths,
    observed: Object.freeze({
      compiledBy:
        observation.compilerRoute?.compiledBy === COMPILED_BY.clientCompiler
          ? COMPILED_BY.clientCompiler
          : null,
      clientRevision: freezeRevision(observation.clientRevision),
      integrationRevision: freezeRevision(observation.integrationRevision),
      receipts: channelValid
        ? PRODUCTION_OBSERVATION_ROSTER
        : imageValid
          ? IMAGE_ACTIVATION_RECEIPTS
          : Object.freeze([]),
      production: imageValid
        ? Object.freeze({
            tenantId: image.production.tenantId,
            artifacts: Object.freeze([
              Object.freeze({
                v: image.production.initialArtifact.v,
                tenantId: image.production.initialArtifact.tenantId,
                imageId: image.production.initialStoreImageId,
                assets: Object.freeze([...image.production.initialAssets.keys()]),
              }),
              Object.freeze({
                v: image.production.successorArtifact.v,
                tenantId: image.production.successorArtifact.tenantId,
                imageId: image.production.successorStoreImageId,
                assets: Object.freeze([...image.production.successorAssets.keys()]),
              }),
            ]),
            manifests: Object.freeze([
              image.production.initialManifest,
              image.production.successorManifest,
            ]),
            imageActivation: image.activation,
            channelActivation: channelValid ? channel.activation : null,
            channelEvent: channelValid ? channel.event : null,
            applyResult: channelValid ? channel.applyResult : null,
            gets: Object.freeze({
              initial: image.gets,
              successor: channelValid ? channel.gets : Object.freeze([]),
            }),
            finalDom: channelValid ? channel.finalDom : null,
          })
        : null,
    }),
    productionObjects: PRODUCTION_OBJECTS,
  });
}

export async function runIntegration({
  clientDom,
  integrationDom,
  sentinelBeforeBoot,
  booted,
  successorDeltaUrls = [],
  fetchedSuccessorUrls = [],
  delivery = {},
}) {
  const comparable =
    typeof clientDom === "string" &&
    typeof integrationDom === "string" &&
    clientDom.length > 0 &&
    integrationDom.length > 0;
  const fetched = new Set(fetchedSuccessorUrls);
  const reached = successorDeltaUrls.every((url) => fetched.has(url));
  const evaluated = evaluateProductionDelivery(delivery);
  return {
    booted: booted === true,
    viaChannel: evaluated.viaChannel,
    viaImage: evaluated.viaImage,
    domMatchesClient: comparable === true && clientDom === integrationDom,
    singleInstanceEnforced: sentinelBeforeBoot === true,
    successorDeltaReached: successorDeltaUrls.length > 0 && reached,
    successorDeltaUrls: [...successorDeltaUrls],
    falsePaths: evaluated.falsePaths,
    observed: evaluated.observed,
    productionObjects: evaluated.productionObjects,
    unreachable: unreachableAccount(evaluated.falsePaths),
  };
}
