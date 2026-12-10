// epoxy, node-worker's network stack (TCP, TLS and HTTP over a WISP
// relay), as a browser image input. node-worker's default `epoxyBase` is a third-party CDN; the thin
// image ships a pinned build itself, so the page loads it only from the image's own origin.
//
// The pin is the published npm package `@mercuryworkshop/epoxy-tls`'s `dist/full.js` and
// `dist/full.wasm` (MIT), by the package tarball's npm integrity; a download that differs is
// refused, so the files extracted from it are the published ones. It must be 3.0.0-alpha.4 or later:
// earlier builds read a stream body back from `Request.body`, which Firefox lacks, and send it empty.
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

/** The files the page needs: `<base>/full.js` is imported and `<base>/full.wasm` fetched. */
export const EPOXY_FILES = ["full.js", "full.wasm"] as const;
/**
 * Where the image carries epoxy: a host asset (late group `host`), so no pack holds it and nothing
 * fetches it until node-worker's first relay connection imports `<base>/full.js`.
 */
export const EPOXY_IMAGE_ROOT = "host/epoxy";

export interface EpoxyPin {
  readonly package: string;
  readonly version: string;
  readonly url: string;
  readonly integrity: string;
  readonly license: string;
}

/**
 * Stages the pinned epoxy build under `<staging>/host/epoxy/` with its license. `tarball` returns
 * the package archive already verified against `pin.integrity`; `untar` extracts it (one leading
 * path component stripped). A package without these files fails the copy.
 */
export async function stageEpoxy(
  staging: string,
  tarball: () => Promise<Buffer>,
  untar: (bytes: Buffer, target: string) => Promise<void>,
): Promise<void> {
  const extracted = await mkdtemp(join(staging, ".epoxy-"));
  try {
    await untar(await tarball(), extracted);
    const dist = join(extracted, "dist");
    const target = join(staging, EPOXY_IMAGE_ROOT);
    await mkdir(target, { recursive: true });
    for (const name of EPOXY_FILES) await cp(join(dist, name), join(target, name));
    await cp(join(extracted, "LICENSE"), join(target, "LICENSE"));
  } finally {
    await rm(extracted, { recursive: true, force: true });
  }
}
