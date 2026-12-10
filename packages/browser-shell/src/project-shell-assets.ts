import {
  HELM_DOCK_ATTRIBUTE,
  HELM_DOCK_EMPTY_PAGE_ATTRIBUTE,
  HELM_LOGIN_REQUIRED_ATTRIBUTE,
} from "@karst/client-runtime/helm-document";
import { hashCanonicalId } from "@karst/crypto";
import { BROWSER_SHELL_ASSET_KINDS, BROWSER_SHELL_ASSET_ROOT } from "@karst/os/browser-layout";

import {
  ownProjectBrowserBootstrapV1,
  type ProjectBrowserBootstrapV1,
} from "./project-bootstrap-protocol";
import {
  ownProjectShellAssetManifestV5,
  PROJECT_SHELL_IDENTITY_META_NAME,
  type ProjectShellAssetManifestV5,
  type ProjectShellAssetV1,
} from "./project-browser-protocol";
import {
  PROJECT_HELM_ELEMENT_ATTRIBUTE,
  PROJECT_HELM_SIDE_ELEMENT_ATTRIBUTE,
  PROJECT_PROGRAMS_ELEMENT_ATTRIBUTE,
  PROJECT_HELM_HIGHLIGHTER_MODULE_ATTRIBUTE,
  PROJECT_HELM_MODULE_ATTRIBUTE,
} from "./project-browser-helm";
import {
  PROJECT_HISTORY_ELEMENT_ATTRIBUTE,
  PROJECT_HISTORY_MODULE_ATTRIBUTE,
} from "./project-browser-history";
import {
  PROJECT_LOGS_ELEMENT_ATTRIBUTE,
  PROJECT_LOGS_MODULE_ATTRIBUTE,
  PROJECT_PROJECTION_ELEMENT_ATTRIBUTE,
  PROJECT_PROJECTION_GRAPH_MODULE_ATTRIBUTE,
  PROJECT_PROJECTION_MODULE_ATTRIBUTE,
  PROJECT_PROVIDERS_ELEMENT_ATTRIBUTE,
  PROJECT_PROVIDERS_MODULE_ATTRIBUTE,
  PROJECT_RESOURCES_ELEMENT_ATTRIBUTE,
  PROJECT_RESOURCES_MODULE_ATTRIBUTE,
  PROJECT_SETTINGS_ELEMENT_ATTRIBUTE,
  PROJECT_SETTINGS_MODULE_ATTRIBUTE,
} from "./project-browser-settings";
import { PROGRAM_RUNTIME_META_NAME } from "./program-protocol";
import { DEFAULT_FAVICON_ATTRIBUTE, DEFAULT_FAVICON_HREF } from "./project-favicon";
import { PROJECT_HELM_BASE_MODULE_ATTRIBUTE } from "./project-shell-module-loader";

const encoder = new TextEncoder();

function asset(
  bytes: Uint8Array,
  mediaType: ProjectShellAssetV1["mediaType"],
): ProjectShellAssetV1 {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0)
    throw new TypeError("project shell asset must be non-empty bytes");
  const contentId = hashCanonicalId("b3:", bytes) as `b3:${string}`;
  const { kind, extension } = BROWSER_SHELL_ASSET_KINDS[mediaType];
  return Object.freeze({
    contentId,
    path: `${BROWSER_SHELL_ASSET_ROOT}${kind}/${contentId}`,
    file: `project.${contentId.slice(3)}.${extension}`,
    bytes: bytes.byteLength,
    mediaType,
  });
}

export interface ProjectShellAssetBytesV1 {
  readonly bytes: Uint8Array;
  readonly mediaType: ProjectShellAssetV1["mediaType"];
}

/**
 * The shell's Helm modules: the release partition's `karst/helm/panel` root,
 * which exports the chrome, chat, History, Providers and Settings mounts, and its static closure. An
 * application of the same partition imports the same URLs, so both share one instance.
 */
export interface ProjectShellPanelLibraryV1 {
  /** A module that registers the root's lazy table, then re-exports the `karst/helm/panel` root. */
  readonly entry: string;
  /** The base runtime; its `documentHydrationPending` gates the first render of a shell panel. */
  readonly base: string;
  /** Every module the shell loads before rendering a panel, for `modulepreload`. */
  readonly preloads: readonly string[];
  /** Exact bytes of every module the shell serves, by URL: the preloads and what they import. */
  readonly modules: ReadonlyMap<string, Uint8Array>;
}

/**
 * A shell as data, as it crosses to serving: its eight members' bytes, its panel and the identity
 * they hash to. {@link projectShellAssetsFromData} rebuilds it.
 */
export interface ProjectShellDataV1 extends ProjectShellAssetInput {
  readonly identity: `b3:${string}`;
  readonly panel?: ProjectShellPanelLibraryV1;
}

/** A content-addressed client module URL; no quoting or markup can enter an attribute. */
const CLIENT_MODULE_URL = /^\/m\/(?:r\/)?b3-[0-9a-f]{32}\.js$/u;

export interface ProjectShellAssetInput {
  readonly javascript: Uint8Array;
  readonly stylesheet: Uint8Array;
  /** The frozen UI stylesheet (`scripts/gen-ui-style.mts`). */
  readonly uiStylesheet: Uint8Array;
  /** Shiki module loaded on demand by either panel delivery mode. */
  readonly highlighterJavascript: Uint8Array;
  /** The projection graph's G6 module (`projection-graph-runtime.ts`), loaded on the graph's first open. */
  readonly graphJavascript: Uint8Array;
  /** The program runtime module (`program-runtime-entry.ts`), loaded on the first program mount. */
  readonly programRuntimeJavascript: Uint8Array;
  /** DM Sans latin and latin-ext variable woff2, named by the shell stylesheet's `@font-face`. */
  readonly sansFontLatin: Uint8Array;
  readonly sansFontLatinExt: Uint8Array;
}

const MEMBERS = Object.freeze([
  ["javascript", "text/javascript"],
  ["stylesheet", "text/css"],
  ["uiStylesheet", "text/css"],
  ["highlighterJavascript", "text/javascript"],
  ["graphJavascript", "text/javascript"],
  ["programRuntimeJavascript", "text/javascript"],
  ["sansFontLatin", "font/woff2"],
  ["sansFontLatinExt", "font/woff2"],
] as const);

/**
 * Members a `withPanel` input carries over from its shell: each held byte array with the asset
 * already hashed from it. Only an input array that is that exact array reuses the asset.
 */
const CARRIED_MEMBERS = new WeakMap<
  ProjectShellAssetInput,
  Readonly<Record<keyof ProjectShellAssetInput, { bytes: Uint8Array; asset: ProjectShellAssetV1 }>>
>();

/**
 * The shell from a frozen manifest's bytes and its members' files, read by manifest file name. Each
 * member is hashed; bytes that differ from their manifest entry refuse.
 */
export async function projectShellAssetsFromBytes(
  manifestBytes: Uint8Array,
  read: (file: string) => Promise<Uint8Array> | Uint8Array,
  panel?: ProjectShellPanelLibraryV1,
): Promise<ProjectShellAssets> {
  const manifest = ownProjectShellAssetManifestV5(
    JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes)) as unknown,
  );
  const files = await Promise.all(
    MEMBERS.map(([member]) => Promise.resolve(read(manifest[member].file))),
  );
  const shell = new ProjectShellAssets(
    Object.fromEntries(MEMBERS.map(([member], index) => [member, files[index]!])) as Record<
      keyof ProjectShellAssetInput,
      Uint8Array
    >,
    panel,
  );
  // Both manifests come from `ownProjectShellAssetManifestV5`, so equal members serialize equally.
  if (JSON.stringify(shell.manifest) !== JSON.stringify(manifest))
    throw new TypeError("frozen project shell bytes differ from their manifest");
  return shell;
}

/**
 * The shell `data` describes. The rebuild hashes the eight members' bytes into the manifest, so
 * bytes or a panel URL list of another identity are refused. Panel module bytes are not hashed:
 * their URLs are content-addressed and cross in the same message as the bytes, so only the URL
 * list's shape is checked (`base` first, every preload and the entry present).
 */
export function projectShellAssetsFromData(data: ProjectShellDataV1): ProjectShellAssets {
  const panel = data.panel;
  if (
    panel !== undefined &&
    (panel.preloads[0] !== panel.base ||
      !panel.preloads.includes(panel.entry) ||
      panel.preloads.some((url) => !panel.modules.has(url)))
  )
    throw new TypeError("project shell data has a panel module list without its modules");
  const shell = new ProjectShellAssets(data, panel);
  if (shell.identity !== data.identity)
    throw new TypeError("project shell data differs from its identity");
  return shell;
}

/** Content-addressed shell bytes a gateway can serve without package-private routes. */
export class ProjectShellAssets {
  readonly manifest: ProjectShellAssetManifestV5;
  /**
   * The shell identity: the manifest, which names the UI stylesheet, and
   * the Helm panel modules (`entry` and `preloads`, whose first member is `base`). Their URLs are
   * content-addressed, so equal identities serve equal bytes.
   */
  readonly identity: `b3:${string}`;
  /** `undefined` when the service has no partition to load Helm from; the shell then reports it. */
  readonly panel: ProjectShellPanelLibraryV1 | undefined;
  readonly #byPath: ReadonlyMap<string, ProjectShellAssetBytesV1>;

  constructor(input: ProjectShellAssetInput, panel?: ProjectShellPanelLibraryV1) {
    if (
      panel !== undefined &&
      [panel.entry, panel.base, ...panel.preloads].some((url) => !CLIENT_MODULE_URL.test(url))
    ) {
      throw new TypeError(
        "project shell panel modules must be content-addressed client module URLs",
      );
    }
    this.panel = panel;
    const carried = CARRIED_MEMBERS.get(input);
    const held = (member: keyof ProjectShellAssetInput) =>
      carried?.[member].bytes === input[member] ? carried[member] : undefined;
    const bytes = Object.fromEntries(
      MEMBERS.map(([member]) => [member, held(member)?.bytes ?? new Uint8Array(input[member])]),
    ) as Record<keyof ProjectShellAssetInput, Uint8Array>;
    this.manifest = ownProjectShellAssetManifestV5({
      revision: 5,
      ...Object.fromEntries(
        MEMBERS.map(([member, mediaType]) => [
          member,
          held(member)?.asset ?? asset(bytes[member], mediaType),
        ]),
      ),
    });
    this.identity = hashCanonicalId(
      "b3:",
      encoder.encode(
        JSON.stringify({
          manifest: this.manifest,
          panel: panel === undefined ? null : { entry: panel.entry, preloads: panel.preloads },
        }),
      ),
    ) as `b3:${string}`;
    this.#byPath = new Map<string, ProjectShellAssetBytesV1>(
      MEMBERS.map(([member, mediaType]) => [
        this.manifest[member].path,
        Object.freeze({ bytes: bytes[member], mediaType }),
      ]),
    );
  }

  /**
   * This shell's bytes with `panel` and, when given, another UI stylesheet. The members it
   * keeps carry their assets, so only a given stylesheet is hashed.
   */
  withPanel(
    panel: ProjectShellPanelLibraryV1 | undefined,
    uiStylesheet?: Uint8Array,
  ): ProjectShellAssets {
    const carried = Object.fromEntries(
      MEMBERS.map(([member]) => [
        member,
        {
          bytes: this.#byPath.get(this.manifest[member].path)!.bytes,
          asset: this.manifest[member],
        },
      ]),
    ) as Record<keyof ProjectShellAssetInput, { bytes: Uint8Array; asset: ProjectShellAssetV1 }>;
    const input = Object.fromEntries(
      MEMBERS.map(([member]) => [member, carried[member].bytes]),
    ) as Record<keyof ProjectShellAssetInput, Uint8Array>;
    if (uiStylesheet !== undefined) input.uiStylesheet = uiStylesheet;
    CARRIED_MEMBERS.set(input, carried);
    return new ProjectShellAssets(input, panel);
  }

  /** This shell as data, sharing its byte arrays. */
  data(): ProjectShellDataV1 {
    return Object.freeze({
      ...(Object.fromEntries(
        MEMBERS.map(([member]) => [member, this.#byPath.get(this.manifest[member].path)!.bytes]),
      ) as Record<keyof ProjectShellAssetInput, Uint8Array>),
      identity: this.identity,
      ...(this.panel === undefined ? {} : { panel: this.panel }),
    });
  }

  read(pathname: string): ProjectShellAssetBytesV1 | null {
    const found = this.#byPath.get(pathname);
    return found === undefined
      ? null
      : Object.freeze({ bytes: new Uint8Array(found.bytes), mediaType: found.mediaType });
  }

  /**
   * Every asset and panel module this shell serves, by content-addressed path, without copying:
   * a gateway keeps them readable after replacing this shell.
   */
  retiredBytes(): Readonly<{
    assets: ReadonlyMap<string, ProjectShellAssetBytesV1>;
    panelModules: ReadonlyMap<string, Uint8Array>;
  }> {
    return Object.freeze({
      assets: this.#byPath,
      panelModules: this.panel?.modules ?? new Map<string, Uint8Array>(),
    });
  }

  /**
   * One of the shell's Helm modules. The gateway serves it only where no publication or program
   * activation serves the path: the bytes at a content-addressed URL are the same either way.
   */
  readPanelModule(pathname: string): Uint8Array | undefined {
    return this.panel?.modules.get(pathname);
  }

  /**
   * The UI stylesheet is a document `<link>`: document stylesheets precede every adopted
   * stylesheet in the cascade, so the project stylesheet the document host adopts always comes
   * after it, whichever project stylesheet is installed or swapped in.
   */
  html(bootstrap: ProjectBrowserBootstrapV1): Uint8Array {
    return this.document({ bootstrap, inert: true });
  }

  /**
   * The one project document shape, composed of three
   * parts so a streamed SSR document is written in exactly the same shape:
   *
   *   {@link start}   `<head>` (panel and shell CSS, the program runtime module path, the shell
   *                   identity, optional trusted head markup, the bootstrap JSON, the shell
   *                   module, an SSR render's head markup), then the
   *                   Helm element and the opening
   *                   application mount;
   *   `mountHtml`     trusted mount content (renderer output or escaped text);
   *   {@link mountEnd} the mount's `</div>` and the inert shell-end marker;
   *   {@link end}     any further JSON carriers (the terminal witness or refusal record, which a
   *                   streamed document writes after its later fragments) and the closing tags.
   *
   * Every JSON carrier is `<`-escaped. `headHtml`, `renderedHeadHtml` and `mountHtml` are
   * already-encoded markup. `renderedHeadHtml` is the SSR render's own head markup (its asset links
   * and the page's `@solidjs/meta` tags); it closes `<head>`, after the bootstrap carrier and the
   * shell module, so nothing in it can swallow those two. It does precede the panel element and
   * the mount: Solid escapes a head script body only for `</script`, so an authored `<Script>` body
   * containing `<!--<script` (the script-data double-escaped state) can still swallow the rest of
   * the document, panel and mount included. That is the authoring model's own edge case, not
   * guarded here.
   *
   * The bootstrap carrier and the shell module sit in `<head>`, ahead of any authored markup in
   * `mountHtml`. Authored `innerHTML` can otherwise contain raw `<textarea>`, `<!--`, `<plaintext>`
   * or `<script>` text: the HTML parser's tokenizer states for those elements swallow everything
   * that follows as their own content (or, for an unterminated comment, to end of file), including
   * any later `<script>` and its sibling markup — so a carrier or the shell module placed after the
   * mount can silently vanish with no diagnostic. `<head>` is parsed and closed before `mountHtml`
   * is ever reached, so nothing in `mountHtml` can shadow what is already there. For the same
   * reason the panel element precedes the mount (it is protected from `mountHtml`, not from
   * `renderedHeadHtml`, above): the standalone panel reads it once at shell start.
   *
   * `moduleAsync` (the streamed SSR document only): the shell module runs as soon as it
   * is fetched, while fragments still stream; the shell waits for the shell-end marker (or the end
   * of parsing) before it reads the mount. Otherwise the module is deferred and runs after parsing.
   */
  document(input: {
    readonly bootstrap: ProjectBrowserBootstrapV1;
    readonly inert: boolean;
    readonly headHtml?: string;
    readonly mountHtml?: string;
    readonly carriers?: readonly ProjectDocumentCarrierV1[];
    readonly moduleAsync?: boolean;
    readonly emptyPage?: boolean;
    readonly loginRequired?: boolean;
  }): Uint8Array {
    return encoder.encode(
      this.start(input) + (input.mountHtml ?? "") + this.mountEnd() + this.end(input.carriers),
    );
  }

  /**
   * Document start through the opening `<div>` tag of the application mount, a plain element so
   * the application owns its landmarks (its own `<main>`). `bodyHtml` is
   * gateway markup written as direct `<body>` children before the mount (the shell's server
   * observation evidence block); never authored output.
   */
  start(input: {
    readonly bootstrap: ProjectBrowserBootstrapV1;
    readonly inert: boolean;
    readonly headHtml?: string;
    readonly renderedHeadHtml?: string;
    readonly bodyHtml?: string;
    readonly moduleAsync?: boolean;
    /** The served release is an untouched empty starter: the dock's host says so. */
    readonly emptyPage?: boolean;
    /** The service sees no model credential source: Helm's aside says so. */
    readonly loginRequired?: boolean;
  }): string {
    const bootstrap = ownProjectBrowserBootstrapV1(input.bootstrap);
    const helmWithheld = bootstrap.helmWithheld === true;
    return (
      '<!doctype html><html><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      // The title until the application sets one, and again once its `<Title>` unmounts: Solid's
      // head registry keeps a document's own title as the fallback.
      "<title>Karst</title>" +
      `<link rel="icon" type="image/svg+xml" ${DEFAULT_FAVICON_ATTRIBUTE} href="${DEFAULT_FAVICON_HREF}">` +
      `<link rel="stylesheet" href="${this.manifest.uiStylesheet.path}">` +
      `<link rel="stylesheet" href="${this.manifest.stylesheet.path}">` +
      // Every page sets text in DM Sans, which the stylesheet's latin face otherwise starts only
      // once the page's first text lays out. Font fetches are CORS-mode, hence `crossorigin`.
      `<link rel="preload" href="${this.manifest.sansFontLatin.path}" as="font" type="font/woff2" crossorigin>` +
      `<meta name="${PROGRAM_RUNTIME_META_NAME}" content="${this.manifest.programRuntimeJavascript.path}">` +
      `<meta name="${PROJECT_SHELL_IDENTITY_META_NAME}" content="${this.identity}">` +
      // A karstbox editor's Helm loads after its first delivery. Its document with no release yet
      // keeps these hints: it has no others, and the application it installs shares these modules.
      (helmWithheld || (bootstrap.karstbox !== undefined && input.headHtml !== undefined)
        ? ""
        : (this.panel?.preloads.map((url) => `<link rel="modulepreload" href="${url}">`).join("") ??
          "")) +
      (input.headHtml ?? "") +
      `<script type="application/json" data-project-bootstrap>${jsonCarrier(bootstrap)}</script>` +
      `<script type="module"${input.moduleAsync === true ? " async" : ""} src="${this.manifest.javascript.path}"></script>` +
      (input.renderedHeadHtml ?? "") +
      "</head><body>" +
      (helmWithheld
        ? ""
        : this.#helmShellHtml(input.emptyPage === true, input.loginRequired === true)) +
      (input.bodyHtml ?? "") +
      `<div data-project-application${input.inert ? " inert" : ""}>`
    );
  }

  /**
   * The Helm aside. Every shell presenter (chrome, standalone panel, History, Projection, Providers,
   * Settings, Logs, Resources) finds its host here, so a document without it starts none of them. The Logs host
   * is written with auth disabled too: an author's document keeps the bytes of an auth-disabled one.
   * Then the dock's host, a body child that takes no box and stays one when the chrome moves the aside,
   * marked when the page is an untouched empty starter (`emptyPage`). The aside is marked when the
   * service sees no model credential source (`loginRequired`).
   */
  #helmShellHtml(emptyPage: boolean, loginRequired: boolean): string {
    // Without a panel library each host has no module path, and the shell reports Helm unavailable.
    const module = (attribute: string): string =>
      this.panel === undefined ? "" : ` ${attribute}="${this.panel.entry}"`;
    return (
      `<aside data-helm-shell data-state="open" data-tab="chat" aria-label="Studio"` +
      (loginRequired ? ` ${HELM_LOGIN_REQUIRED_ATTRIBUTE}` : "") +
      (this.panel === undefined
        ? ""
        : ` ${PROJECT_HELM_BASE_MODULE_ATTRIBUTE}="${this.panel.base}"`) +
      ">" +
      `<div data-helm-chrome${module("data-helm-chrome-module")}></div>` +
      `<div ${PROJECT_HELM_ELEMENT_ATTRIBUTE}${module(PROJECT_HELM_MODULE_ATTRIBUTE)}` +
      ` ${PROJECT_HELM_HIGHLIGHTER_MODULE_ATTRIBUTE}="${this.manifest.highlighterJavascript.path}"></div>` +
      // Every pane but chat starts hidden, matching `data-tab="chat"` before the chrome runs.
      `<div ${PROJECT_PROJECTION_ELEMENT_ATTRIBUTE}${module(PROJECT_PROJECTION_MODULE_ATTRIBUTE)}` +
      ` ${PROJECT_PROJECTION_GRAPH_MODULE_ATTRIBUTE}="${this.manifest.graphJavascript.path}" hidden></div>` +
      `<div ${PROJECT_HISTORY_ELEMENT_ATTRIBUTE}${module(PROJECT_HISTORY_MODULE_ATTRIBUTE)} hidden></div>` +
      `<div ${PROJECT_PROVIDERS_ELEMENT_ATTRIBUTE}${module(PROJECT_PROVIDERS_MODULE_ATTRIBUTE)} hidden></div>` +
      `<div ${PROJECT_SETTINGS_ELEMENT_ATTRIBUTE}${module(PROJECT_SETTINGS_MODULE_ATTRIBUTE)} hidden></div>` +
      `<div ${PROJECT_LOGS_ELEMENT_ATTRIBUTE}${module(PROJECT_LOGS_MODULE_ATTRIBUTE)} hidden></div>` +
      `<div ${PROJECT_RESOURCES_ELEMENT_ATTRIBUTE}${module(PROJECT_RESOURCES_MODULE_ATTRIBUTE)} hidden></div>` +
      `<div ${PROJECT_PROGRAMS_ELEMENT_ATTRIBUTE} hidden></div>` +
      `<div ${PROJECT_HELM_SIDE_ELEMENT_ATTRIBUTE} hidden></div>` +
      `</aside><div ${HELM_DOCK_ATTRIBUTE}${emptyPage ? ` ${HELM_DOCK_EMPTY_PAGE_ATTRIBUTE}` : ""}></div>`
    );
  }

  /** Closes the mount and marks the end of the shell (`PROJECT_SHELL_END_ATTRIBUTE`). */
  mountEnd(): string {
    return `</div><template ${PROJECT_SHELL_END_ATTRIBUTE}></template>`;
  }

  /** JSON carriers after the mount (and after any streamed fragments), then the closing tags. */
  end(carriers: readonly ProjectDocumentCarrierV1[] = []): string {
    let bodyJson = "";
    for (const carrier of carriers) {
      if (!/^data-[a-z-]+$/u.test(carrier.attribute))
        throw new TypeError("project document carrier attribute is invalid");
      bodyJson += `<script type="application/json" ${carrier.attribute}>${jsonCarrier(carrier.value)}</script>`;
    }
    return `${bodyJson}</body></html>`;
  }
}

/** A body-level JSON carrier: `data-bootstrap-witness` or `data-bootstrap-refusal`. */
export interface ProjectDocumentCarrierV1 {
  readonly attribute: string;
  readonly value: unknown;
}

/**
 * Inert marker the gateway writes right after the mount's `</div>` in the first body write. The
 * streamed document's async shell module reads the mount only once it exists or parsing ended.
 */
export const PROJECT_SHELL_END_ATTRIBUTE = "data-shell-end";

/** JSON for an HTML script data block: `<` never appears, so no `</script` or `<!--` can end it. */
function jsonCarrier(value: unknown): string {
  return JSON.stringify(value).replace(/</gu, "\\u003c");
}
