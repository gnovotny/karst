/**
 * The gateway's files: the browser shell's content-addressed assets and Helm panel modules, the
 * modules a program activation retains, and the files of the active and attempted releases'
 * publications; debug files of every retained release.
 */
import { workCount } from "@karst/crypto/work";
import type { ProjectBrowserReleaseV1 } from "@karst/browser-shell/project-browser-protocol";
import { clientContentPathForm, clientDataUrl } from "@karst/atlas";
import {
  isProjectAssetMimeV2,
  projectAssetContentTypeV2,
} from "@karst/nf-transform/project-asset-roster";
import type { ProjectBootstrapLifetime } from "../project-bootstrap-lifetime.js";
import type { BoundProjectPublication, ProjectPublishedFile } from "../publication-store.js";
import { isProjectDebugArtifactPath, projectPublishedFileBytes } from "../publication-reader.js";
import { forwardHttpEntry } from "./application.js";
import { serveDocument } from "./documents.js";
import {
  type ActiveRelease,
  type GatewayCore,
  type GatewayRequest,
  type GatewayRouted,
  isPageNavigation,
  releaseHeaders,
  responseBody,
  sameRequestRelease,
  text,
} from "./shared.js";

function isDigestAddressedBrowserDataFile(file: ProjectPublishedFile): boolean {
  return (
    file.role === "browser-asset" &&
    file.encoding === "utf8" &&
    file.servedPath === clientDataUrl(file.digest) &&
    file.storageKey === file.servedPath.slice(1)
  );
}

function mediaTypeFor(publication: BoundProjectPublication, file: ProjectPublishedFile): string {
  if (file.role === "client-module") return "text/javascript";
  if (file.role === "client-data") return "application/json";
  if (isDigestAddressedBrowserDataFile(file)) return "application/json";
  if (file.role === "client-debug")
    return file.servedPath.split("/").length === 5
      ? "application/json"
      : "text/plain; charset=utf-8";
  if (
    file.servedPath === "/assets/client-revision.json" ||
    file.servedPath.startsWith("/assets/style-index.")
  )
    return "application/json";
  if (
    file.encoding === "utf8" &&
    file.storageKey ===
      `assets/style.${publication.receipt.stylesheetGraph.artifactId.slice("b3:".length)}.css` &&
    file.digest === publication.receipt.stylesheetGraph.cssDigest
  )
    return "text/css";
  if (file.storageKey.startsWith("project-assets/")) {
    const path = `public/${file.storageKey.slice("project-assets/".length)}`;
    const asset = (
      publication.checkpoint as {
        readonly projectAssets?: readonly {
          readonly path?: unknown;
          readonly digest?: unknown;
          readonly mimeType?: unknown;
        }[];
      }
    ).projectAssets?.find(
      (row) => row.path === path && row.digest === file.digest && typeof row.mimeType === "string",
    );
    return isProjectAssetMimeV2(asset?.mimeType)
      ? projectAssetContentTypeV2(asset.mimeType)
      : "application/octet-stream";
  }
  const frozen = (
    publication.checkpoint as {
      readonly frozenSources?: readonly {
        readonly kind?: unknown;
        readonly contentId?: unknown;
        readonly mimeType?: unknown;
      }[];
    }
  ).frozenSources?.find(
    (source) =>
      source.kind === "asset" &&
      source.contentId === file.digest &&
      typeof source.mimeType === "string",
  );
  return typeof frozen?.mimeType === "string" ? frozen.mimeType : "application/octet-stream";
}

function isServablePublicationFile(
  file: ProjectPublishedFile,
  release: ProjectBrowserReleaseV1,
  pathname: string,
): boolean {
  if (file.role === "client-debug") return isProjectDebugArtifactPath(file.servedPath, file.digest);
  if (file.role === "client-module") return clientContentPathForm(file.servedPath) === "module";
  if (file.role === "client-data") return clientContentPathForm(file.servedPath) === "data";
  if (file.role === "client-manifest") return file.servedPath === release.revision.path;
  return (
    file.role === "browser-asset" &&
    ((pathname === release.stylesheet.path && file.digest === release.stylesheet.digest) ||
      (pathname === release.styleIndex?.path && file.digest === release.styleIndex.digest) ||
      isDigestAddressedBrowserDataFile(file) ||
      (file.encoding === "base64" &&
        (file.storageKey.startsWith("project-assets/") ||
          file.servedPath.startsWith("/__karst/style/"))))
  );
}

export function shellAssetRoute(core: GatewayCore, rq: GatewayRequest): GatewayRouted {
  const { replacedShellAssets } = core;
  const { request, pathname } = rq;
  // Content-addressed: a replaced shell's bytes stay valid for documents not yet reloaded.
  const shellAsset = core.shell.read(pathname) ?? replacedShellAssets.get(pathname) ?? null;
  if (shellAsset !== null) {
    if (request.method !== "GET" && request.method !== "HEAD")
      return text("project-method-refused", 405);
    return new Response(request.method === "HEAD" ? null : responseBody(shellAsset.bytes), {
      headers: {
        "content-type":
          shellAsset.mediaType === "font/woff2"
            ? shellAsset.mediaType
            : `${shellAsset.mediaType}; charset=utf-8`,
        "content-length": String(shellAsset.bytes.byteLength),
        "cache-control": "public, max-age=31536000, immutable",
      },
    });
  }
  return undefined;
}

/** The last route: a published file, a retained module, a page navigation's document, or a refusal. */
export async function publishedFileRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  attempt: ProjectBootstrapLifetime | undefined,
  httpEntryRelease: ActiveRelease | null,
): Promise<Response> {
  const { options, lifetimes, replacedPanelModules, notServing } = core;
  const { request, pathname } = rq;
  // Content-addressed files resolve over the attempt's release, `active`, every live attempt's
  // release and every retained release (the feed's window): their path names their bytes, and a
  // page that takes a release's event after a later promotion still installs it in order, while
  // that release is among the 4 retained (`RECENT_RELEASES`). A debug file loads after its page,
  // which may run any retained release; other files resolve over the retained releases only while
  // there is a primary release (a live attempt's, or `active` in phase `active`). Stable-path files
  // (`project-assets/` and `client-revision.json`) resolve against the primary release only — the
  // attempt's with a live attempt header, otherwise `active` — so a file B deleted or changed is
  // never answered from a retained A for a B page. `client-revision.json` also requires the
  // primary release's exact headers.
  const primary = attempt?.selected ?? (core.phase === "active" ? core.active : null);
  const candidates = [
    ...new Set([
      ...(primary === null ? [] : [primary]),
      ...lifetimes.liveSelections(),
      ...(primary !== null || pathname.startsWith("/m/debug/") ? core.retainedReleases() : []),
    ]),
  ];
  const stablePath = (selected: ActiveRelease, file: ProjectPublishedFile): boolean =>
    file.servedPath === selected.release.revision.path ||
    file.storageKey.startsWith("project-assets/");
  const published = candidates.some((selected) =>
    selected.publication.material.files.some(
      (candidate) =>
        candidate.servedPath === pathname &&
        (selected === primary || !stablePath(selected, candidate)),
    ),
  );
  // Program imports retain their own admitted closure, including lazy modules absent from
  // the app roster. The activation owner serves only exact bytes of a live issued record.
  // FILE (COMMENT, security-finding-triage): chokepoint `libraryModule`. It has no reach check, so
  // anyone holding a URL fetches these while any activation retains them. They are installed
  // libraries and a link module naming them, never authored code (which only the reach-checked
  // routes deliver), and the URL is a BLAKE3 hash of the bytes, so none can be guessed. The open
  // preview's library link closure is served the same way, only while the preview is published or
  // awaits its release.
  if (!published && pathname.startsWith("/m/")) {
    // A path names its bytes, so any holder answers it. The program side is asked last: its
    // request crosses to authoring.
    // The shell's Helm modules load with or without an application, and
    // a replaced shell's modules keep loading for documents that have not reloaded yet.
    const bytes =
      core.applicationPreviewInterpreted?.libraryModules?.get(pathname) ??
      core.shell.readPanelModule(pathname) ??
      replacedPanelModules.get(pathname) ??
      (await core.author.program("libraryModule", pathname));
    if (bytes !== undefined && bytes !== null) {
      if (request.method !== "GET" && request.method !== "HEAD")
        return text("project-method-refused", 405);
      return new Response(request.method === "HEAD" ? null : responseBody(bytes), {
        headers: {
          "content-type": "text/javascript; charset=utf-8",
          "content-length": String(bytes.byteLength),
          "cache-control": "public, max-age=31536000, immutable",
        },
      });
    }
  }
  // A deep link or reload of a client route loads the same document as "/";
  // the client Router matches the URL. Published files keep their paths.
  if (!published && !pathname.startsWith("/m/debug/") && isPageNavigation(request, pathname))
    return serveDocument(core, rq);
  if (candidates.length === 0) return notServing();
  let served: { readonly selected: ActiveRelease; readonly file: ProjectPublishedFile } | undefined;
  let releaseRefused = false;
  for (const selected of candidates) {
    const file = selected.publication.material.files.find(
      (candidate) => candidate.servedPath === pathname,
    );
    if (
      file === undefined ||
      !isServablePublicationFile(file, selected.release, pathname) ||
      !selected.record.browserRelease.artifactDigests.some(
        (artifact) => artifact.storageKey === file.storageKey && artifact.digest === file.digest,
      )
    ) {
      continue;
    }
    if (selected !== primary && stablePath(selected, file)) continue;
    if (
      file.servedPath === selected.release.revision.path &&
      !sameRequestRelease(request, selected.release)
    ) {
      releaseRefused = true;
      continue;
    }
    served = { selected, file };
    break;
  }
  if (served === undefined) {
    if (releaseRefused) return text("project-release-refused", 409);
    // With a route directory the host owns every other path: an unmatched request that is no
    // page navigation gets its coded 404 (KST_HTTP_ROUTE_NOT_FOUND).
    if (httpEntryRelease !== null)
      return (await forwardHttpEntry(core, rq, httpEntryRelease)).response;
    return text("project-artifact-refused", 404);
  }
  if (request.method !== "GET" && request.method !== "HEAD")
    return text("project-method-refused", 405);
  const { selected, file } = served;
  const bytes = projectPublishedFileBytes(file);
  if (request.method === "GET") {
    workCount("project-service.published-file-served");
    workCount("project-service.published-file-served.bytes", bytes.byteLength);
  }
  const headers = releaseHeaders(selected.release);
  headers.set("content-type", mediaTypeFor(selected.publication, file));
  headers.set("content-length", String(bytes.byteLength));
  headers.set(
    "cache-control",
    stablePath(selected, file)
      ? "no-store"
      : options.auth !== undefined && pathname.startsWith("/m/debug/")
        ? // A cached copy would answer the next caller without reaching the gate.
          "private, no-store"
        : "public, max-age=31536000, immutable",
  );
  return new Response(request.method === "HEAD" ? null : responseBody(bytes), { headers });
}
