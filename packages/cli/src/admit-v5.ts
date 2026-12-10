import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { decodeAcceptedProjectRevisionV3 } from "@karst/authoring";
import { hashCanonicalId } from "@karst/crypto";
import {
  admitCompleteCanonicalProjectSource,
  type CompleteCanonicalProjectSourceV1,
} from "@karst/atlas";
import {
  canonicalCompleteProjectAssetsV1,
  type CompleteCanonicalProjectAssetsV1,
} from "@karst/authoring/project-session";

import { ejectIntegrityFault, type EjectV5Diagnostic } from "./diagnostics.js";
import {
  decodePortableEjectManifestV2,
  PORTABLE_EJECT_MANIFEST_PATH,
  type PortableEjectManifestV2,
} from "./eject-v5.js";

export type AdmitEjectV5Result =
  | {
      readonly ok: true;
      readonly manifest: PortableEjectManifestV2;
      readonly source: CompleteCanonicalProjectSourceV1;
      readonly assets: CompleteCanonicalProjectAssetsV1;
    }
  | { readonly ok: false; readonly diagnostics: readonly EjectV5Diagnostic[] };

type ReadEjectFile = (path: string) => Promise<Uint8Array>;

async function exactFile(
  read: ReadEjectFile,
  path: string,
  digest: `b3:${string}`,
  byteLength: number,
): Promise<Uint8Array> {
  const bytes = await read(path);
  if (bytes.byteLength !== byteLength || hashCanonicalId("b3:", bytes) !== digest) {
    throw new TypeError(`portable eject bytes differ at ${path}`);
  }
  return bytes;
}

/**
 * Verify emitted bytes and recover only canonical authored source/assets, with a portable tree's
 * accepted dependency files, for a fresh opening.
 */
export function admitEjectV5(dir: string): Promise<AdmitEjectV5Result> {
  return admitEject(async (path) => Uint8Array.from(await readFile(join(dir, path))));
}

/** `admitEjectV5` over a tree held in memory (an export streamed from the service process), by relative path. */
export function admitEjectFilesV5(
  files: ReadonlyMap<string, Uint8Array>,
): Promise<AdmitEjectV5Result> {
  return admitEject(async (path) => {
    const bytes = files.get(path);
    if (bytes === undefined) throw new TypeError(`portable eject tree has no ${path}`);
    return bytes;
  });
}

async function admitEject(read: ReadEjectFile): Promise<AdmitEjectV5Result> {
  try {
    const manifestSource = new TextDecoder().decode(await read(PORTABLE_EJECT_MANIFEST_PATH));
    const manifest = decodePortableEjectManifestV2(manifestSource);
    const source = admitCompleteCanonicalProjectSource({
      revision: 1,
      files: await Promise.all(
        manifest.authored.map(async (file) => ({
          path: file.path,
          kind: file.kind,
          bytes: await exactFile(read, file.path, file.digest, file.byteLength),
        })),
      ),
      dependencies: await Promise.all(
        (manifest.dependencies ?? []).map(async (file) => ({
          path: file.path,
          kind: "dependency" as const,
          bytes: await exactFile(read, file.path, file.digest, file.byteLength),
        })),
      ),
    });
    // The execution rows record the accepted revision's selection; fresh preparation selects
    // again from the source's own NF, so they confer no admission authority.
    decodeAcceptedProjectRevisionV3(
      Buffer.from(manifest.executionContract.acceptedRecordBase64, "base64"),
    );
    const assets = canonicalCompleteProjectAssetsV1(
      {
        revision: 1,
        assets: await Promise.all(
          manifest.assets.map(async (asset) => ({
            path: asset.path,
            bytes: await exactFile(read, asset.path, asset.digest, asset.byteLength),
          })),
        ),
      },
      source.files.map((file) => file.path),
    );
    if (manifest.stylesheet !== undefined) {
      await exactFile(
        read,
        manifest.stylesheet.path,
        manifest.stylesheet.digest,
        manifest.stylesheet.byteLength,
      );
    }
    for (const row of [
      ...(manifest.policy ?? []),
      ...(manifest.records === undefined ? [] : [manifest.records]),
      ...(manifest.native?.scaffolding ?? []),
    ]) {
      await exactFile(read, row.path, row.digest, row.byteLength);
    }
    return { ok: true, manifest, source, assets };
  } catch {
    return { ok: false, diagnostics: [ejectIntegrityFault("manifest-or-bytes")] };
  }
}
