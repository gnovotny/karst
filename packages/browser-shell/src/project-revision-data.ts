import { hashCanonicalId, isCanonicalId } from "@karst/crypto";
import {
  admitNativeSolidDataOperationsPieceV1,
  bindNativeSolidDataOperationsPiecesV1,
  clientDataUrl,
  admitUiArtifactPieceV1,
  decodeUiPlanPartsV1,
  uiPlanPartIdsV1,
  UiPlanError,
  type UiArtifactPieceV1,
  type UiPlanV1,
  NativeSolidDataOperationsError,
  nativeSolidDataOperationsPieceIdsV1,
  type NativeSolidDataOperationsPieceV1,
  type ClientRevisionBootDiagnostic,
} from "@karst/atlas";
import { ProjectClientDataHttpError } from "./project-browser-transport";

export function projectRevisionDataDiagnostic(
  error: unknown,
): ClientRevisionBootDiagnostic | undefined {
  if (!(error instanceof NativeSolidDataOperationsError) && !(error instanceof UiPlanError))
    return undefined;
  return Object.freeze({
    code: error.code,
    fault: error.fault,
    message: error.message,
    params: error.params,
    repairId: error.repair.id,
  });
}

export interface ResolvedUiRevisionData {
  readonly uiPlan: UiPlanV1;
  readonly signalPlan: unknown;
  readonly nativeBytes: Uint8Array;
}

/** A whole-root revision's data: its server identity table, when it names one. */
export interface ResolvedRootRevisionData {
  readonly serverIdentities?: unknown;
}

export type ResolvedRevisionData = ResolvedUiRevisionData | ResolvedRootRevisionData;

/**
 * One document's last verified revision data. Successors fetch only changed contributions: a
 * whole root's server identity table when its hash differs from the last one read, an island's
 * changed UI and native parts.
 */
export function createProjectRevisionDataLoader(
  read: (ref: Readonly<{ url: string; hash: string }>) => Promise<Uint8Array>,
) {
  let data = new Map<string, Uint8Array>();
  let parts = new Map<string, NativeSolidDataOperationsPieceV1>();
  let uiParts = new Map<string, UiArtifactPieceV1>();
  let ui: Readonly<{ index: UiArtifactPieceV1; plan: UiPlanV1 }> | undefined;
  let identities: Readonly<{ hash: string; value: unknown }> | undefined;
  const fetch = async (digest: `b3:${string}`): Promise<Uint8Array> => {
    try {
      return await read({ url: clientDataUrl(digest), hash: digest });
    } catch (cause) {
      if (!(cause instanceof ProjectClientDataHttpError) || cause.status !== 404) throw cause;
      throw Object.assign(new NativeSolidDataOperationsError("image-entry-missing", digest), {
        cause,
      });
    }
  };
  return async (bytes: Uint8Array): Promise<ResolvedRevisionData | undefined> => {
    const manifest = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    if (manifest.revision === 9) {
      const ref = manifest.serverIdentities as Record<string, unknown> | undefined;
      if (ref === undefined) return Object.freeze({});
      if (
        ref === null ||
        typeof ref !== "object" ||
        Object.keys(ref).length !== 2 ||
        !isCanonicalId("b3:", ref.hash) ||
        ref.url !== clientDataUrl(ref.hash as string)
      )
        throw new TypeError("project client revision.serverIdentities is not a data reference");
      const hash = ref.hash as `b3:${string}`;
      if (identities?.hash !== hash) {
        const body = await fetch(hash);
        if (hashCanonicalId("b3:", body) !== hash)
          throw new NativeSolidDataOperationsError("image-entry-digest-mismatch", hash);
        identities = Object.freeze({
          hash,
          value: JSON.parse(new TextDecoder().decode(body)) as unknown,
        });
      }
      return Object.freeze({ serverIdentities: identities.value });
    }
    if (manifest.revision !== 6) return undefined;
    const id = (field: string): `b3:${string}` => {
      const value = manifest[field];
      if (!isCanonicalId("b3:", value))
        throw new NativeSolidDataOperationsError("malformed-artifact", field);
      return value as `b3:${string}`;
    };
    const nextData = new Map<string, Uint8Array>();
    // The document's own service issued these digests and serves the bytes.
    const retained = async (digest: `b3:${string}`): Promise<Uint8Array> => {
      const body = data.get(digest) ?? Uint8Array.from(await fetch(digest));
      nextData.set(digest, body);
      return body;
    };
    const nextUiParts = new Map<string, UiArtifactPieceV1>();
    const loadUi = async (): Promise<Readonly<{ index: UiArtifactPieceV1; plan: UiPlanV1 }>> => {
      const digest = id("uiPlanDataDigest");
      let index = uiParts.get(digest);
      if (index === undefined) {
        const bytes = await fetch(digest);
        try {
          index = admitUiArtifactPieceV1({ id: digest, bytes });
        } catch (error) {
          if (!(error instanceof UiPlanError) || error.reason !== "reference") throw error;
          throw new NativeSolidDataOperationsError("image-entry-digest-mismatch", digest);
        }
      }
      if (isCanonicalId("b3:", manifest.uiPlanDigest) && manifest.uiPlanDigest !== digest) {
        throw new UiPlanError("image-binding", "uiPlanDigest");
      }
      nextUiParts.set(digest, index);
      await Promise.all(
        uiPlanPartIdsV1(index).map(async (id) => {
          const piece = uiParts.get(id) ?? admitUiArtifactPieceV1({ id, bytes: await fetch(id) });
          nextUiParts.set(id, piece);
        }),
      );
      return ui?.index === index
        ? ui
        : Object.freeze({ index, plan: decodeUiPlanPartsV1(index, (id) => nextUiParts.get(id)) });
    };
    const [nextUi, signalPlan, nativeBytes] = await Promise.all([
      loadUi(),
      retained(id("signalPlanDigest")).then(
        (body) => JSON.parse(new TextDecoder().decode(body)) as unknown,
      ),
      retained(id("nativeDataDigest")),
    ]);
    const nextParts = new Map<string, NativeSolidDataOperationsPieceV1>();
    const pieces = await Promise.all(
      nativeSolidDataOperationsPieceIdsV1(nativeBytes).map(async (digest) => {
        const piece =
          parts.get(digest) ??
          admitNativeSolidDataOperationsPieceV1({ id: digest, bytes: await fetch(digest) });
        nextParts.set(digest, piece);
        return piece;
      }),
    );
    bindNativeSolidDataOperationsPiecesV1(nativeBytes, pieces);
    data = nextData;
    parts = nextParts;
    uiParts = nextUiParts;
    ui = nextUi;
    return Object.freeze({ uiPlan: nextUi.plan, signalPlan, nativeBytes });
  };
}
