/**
 * HTTP document assembly for an issued bootstrap
 * (`docs/specs/client-delivery.md#server-rendering`).
 *
 * The bootstrap lifetime (`project-bootstrap-lifetime.ts`) selects, retains and correlates the
 * attempt; this module turns the host's frames into document bytes. An SSR document is streamed:
 * {@link ssrDocumentStart} is the first body write, up
 * to the shell-end marker; the host's later chunks follow verbatim; {@link ssrDocumentEnd} writes
 * the terminal carrier (the witness, or the refusal record) and the closing tags. EOF without
 * that end is an incomplete document the browser detects.
 *
 * Script policy: the gateway itself writes one executable inline script in `<head>`, Solid's own
 * hydration script, which only installs `_$HY` event capture. The shell's `headHtml` is Solid's head
 * markup for the render, written as received: its asset links and the page's `@solidjs/meta` tags,
 * which may include authored `<Script>` bodies. It closes `<head>`, after the bootstrap carrier and
 * the shell module. A `<Title>` in the shell is one inline script there that sets the document
 * title, its text a JSON string; a `<Title>` in a section that resolves later is applied by Solid's
 * streamed head script. The shell module is `async` in the streamed document. After the root,
 * Solid's streamed fragment scripts swap each resolved section's template into its placeholder and
 * settle its serialized data. Everything else is a JSON data block. No CSP is added.
 *
 * Server observation evidence: a shell or chunk frame's `observation` table is
 * written as one `<script type="application/json" data-tro-table>` block, a direct `<body>` child
 * before the HTML it indexes: before the mount for the shell, before the chunk's HTML after it.
 */
import { encodeSsrEvidenceBlockV1, type SsrEvidenceCarriedV1 } from "@karst/atlas";
import { projectModulePreloadHtml } from "./project-library-preloads.js";
import type {
  ProjectBrowserCursorV1,
  ProjectBrowserReleaseV1,
} from "@karst/browser-shell/project-browser-protocol";
import {
  grantDigest,
  ownBootstrapRefusalRecordV1,
  ownBootstrapShellGrantV1,
  ownBootstrapTerminalWitnessV1,
  ownProjectBrowserBootstrapV1,
  type BootstrapAttemptIdV1,
  type BootstrapBoundaryV1,
  type BootstrapDiagnosticV1,
  type BootstrapFailureV1,
  type BootstrapShellGrantV1,
  type BootstrapWitnessOutcomeV1,
  type ProjectBootstrapRefusalV1,
  type ProjectBrowserBootstrapV1,
} from "@karst/browser-shell/project-bootstrap-protocol";
import type { ProjectShellAssets } from "@karst/browser-shell/project-shell-assets";
import {
  UI_BOOTSTRAP_HYDRATION_SCRIPT_V1,
  type UiBootstrapFrameV1,
} from "@karst/app-host/ui-bootstrap-protocol";

/** A served, content-addressed publication path; no quoting or markup can enter the attribute. */
const STYLESHEET_PATH = /^\/[A-Za-z0-9._~:/-]+$/u;

const encoder = new TextEncoder();

/** The document block of one evidence table; empty when the frame carries none. */
export function ssrEvidenceBlockHtml(observation: SsrEvidenceCarriedV1 | undefined): string {
  return observation === undefined
    ? ""
    : `<script type="application/json" data-tro-table>${encodeSsrEvidenceBlockV1(observation)}</script>`;
}

/** The host's shell frame and the gateway's own selection for one issued attempt. */
export interface SsrDocumentStartInput {
  /** The document's bootstrap record without `selection` (origin, client, paths, bounds). */
  readonly base: Omit<ProjectBrowserBootstrapV1, "selection">;
  readonly attemptId: BootstrapAttemptIdV1;
  readonly release: ProjectBrowserReleaseV1;
  readonly cursor: ProjectBrowserCursorV1;
  /** The document request's route; the host must have rendered exactly this one. */
  readonly route: { readonly pathname: string; readonly search: string };
  /** The image a reserved reload target pinned, when there is one. */
  readonly releaseImageId?: string;
  readonly shell: Extract<UiBootstrapFrameV1, { readonly kind: "shell" }>;
  readonly assets: ProjectShellAssets;
  readonly modulePreloads?: readonly string[];
  /** The selected record's `emptyPage`: the dock's host says the page is an empty starter. */
  readonly emptyPage?: boolean;
  /** The gateway's `loginRequired`: Helm's aside says the service sees no credential source. */
  readonly loginRequired?: boolean;
}

export interface SsrDocumentStart {
  /** The first body write: head, panel element, mount with the native shell, shell-end marker. */
  readonly bytes: Uint8Array;
  readonly grant: BootstrapShellGrantV1;
  /** What the terminal carrier binds to. */
  readonly grantDigest: `b3:${string}`;
}

/**
 * The document's link to the stylesheet of the release it selects. It is render-blocking, so the
 * first paint has the application's styles; the browser removes it once that release's first
 * installation commits its adopted sheet.
 */
export function releaseStylesheetLinkHtml(release: ProjectBrowserReleaseV1): string {
  const path = release.stylesheet.path;
  if (!STYLESHEET_PATH.test(path)) throw new TypeError("release stylesheet path is invalid");
  return `<link rel="stylesheet" data-release-stylesheet href="${path}">`;
}

/**
 * Correlate the host's shell with the gateway's selection (the grant) and write the document up to
 * the shell-end marker. Throws `TypeError` for a shell naming another route or image, or one the
 * document contract refuses (a new inline script, another stylesheet); the caller then fails the
 * attempt before any byte is sent.
 */
export function ssrDocumentStart(input: SsrDocumentStartInput): SsrDocumentStart {
  const { shell } = input;
  if (shell.route.pathname !== input.route.pathname || shell.route.search !== input.route.search) {
    throw new TypeError("host answered for another route");
  }
  const grant = ownBootstrapShellGrantV1({
    revision: 1,
    kind: "bootstrap-shell-grant",
    attemptId: input.attemptId,
    browserClientId: input.base.browserClientId,
    release: input.release,
    cursor: input.cursor,
    releaseImageId: shell.releaseImageId,
    uiPlanDigest: shell.uiPlanDigest,
    clientScopeEpoch: shell.clientScopeEpoch,
    route: shell.route,
    hydration: shell.hydration,
  });
  if (input.releaseImageId !== undefined && grant.releaseImageId !== input.releaseImageId) {
    throw new TypeError("host answered for another image");
  }
  // Exactly the admitted renderer's script bytes; anything else would be a new inline script.
  if (shell.hydrationScript !== UI_BOOTSTRAP_HYDRATION_SCRIPT_V1)
    throw new TypeError("SSR hydration script is not the native script");
  if (typeof shell.html !== "string") throw new TypeError("SSR html is not text");
  const bootstrap = ownProjectBrowserBootstrapV1({
    ...input.base,
    selection: { kind: "ssr", grant },
  });
  const text =
    input.assets.start({
      bootstrap,
      inert: true,
      moduleAsync: true,
      bodyHtml: ssrEvidenceBlockHtml(shell.observation),
      headHtml:
        projectModulePreloadHtml(input.modulePreloads ?? []) +
        releaseStylesheetLinkHtml(input.release) +
        shell.hydrationScript,
      renderedHeadHtml: shell.headHtml,
      emptyPage: input.emptyPage === true,
      loginRequired: input.loginRequired === true,
    }) +
    `<div data-app-host data-app-mount data-ssr-root>${shell.html}</div>` +
    input.assets.mountEnd();
  return Object.freeze({ bytes: encoder.encode(text), grant, grantDigest: grantDigest(grant) });
}

/** How a streamed SSR document ends. */
export type SsrDocumentTerminal =
  /** Document completion: every failed or pending section is listed for native recovery. */
  | {
      readonly kind: "witness";
      readonly outcome: BootstrapWitnessOutcomeV1;
      readonly fragments: readonly { readonly boundary: BootstrapBoundaryV1 }[];
    }
  /** The refusal record (KST_SSR_REFUSED_AFTER_SHELL with its cause); never a completion witness. */
  | {
      readonly kind: "refusal";
      readonly diagnostic: BootstrapDiagnosticV1;
      readonly boundary: BootstrapBoundaryV1 | null;
    };

/**
 * The witness names each failed plan region once. A region rendered more than once (a list) can
 * fail under several hydration ids; the gateway correlates recovery by hydration id.
 */
function witnessBoundaries(
  fragments: readonly { readonly boundary: BootstrapBoundaryV1 }[],
): readonly BootstrapBoundaryV1[] {
  const seen = new Set<string>();
  const boundaries: BootstrapBoundaryV1[] = [];
  for (const { boundary } of fragments) {
    const key = `${boundary.declarationSlot}\u0000${boundary.siteId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    boundaries.push(
      Object.freeze({ declarationSlot: boundary.declarationSlot, siteId: boundary.siteId }),
    );
  }
  return Object.freeze(boundaries);
}

/** The last body write: the terminal carrier bound to the attempt's grant, then the closing tags. */
export function ssrDocumentEnd(
  start: Pick<SsrDocumentStart, "grant" | "grantDigest">,
  terminal: SsrDocumentTerminal,
  assets: ProjectShellAssets,
): Uint8Array {
  const attemptId = start.grant.attemptId;
  const carrier =
    terminal.kind === "witness"
      ? {
          attribute: "data-bootstrap-witness",
          value: ownBootstrapTerminalWitnessV1({
            revision: 1,
            kind: "bootstrap-terminal-witness",
            attemptId,
            grantDigest: start.grantDigest,
            outcome: terminal.outcome,
            failedBoundaries: witnessBoundaries(terminal.fragments),
          }),
        }
      : {
          attribute: "data-bootstrap-refusal",
          value: ownBootstrapRefusalRecordV1({
            revision: 1,
            kind: "bootstrap-refusal",
            attemptId,
            grantDigest: start.grantDigest,
            diagnostic: terminal.diagnostic,
            boundary: terminal.boundary,
          }),
        };
  return encoder.encode(assets.end([carrier]));
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => `&#${character.charCodeAt(0)};`);
}

/** Server-written failure text: the code and its closed params, never authored output. */
function failureText(diagnostic: BootstrapFailureV1["diagnostic"]): string {
  const params = Object.entries(diagnostic.params)
    .map(([key, value]) => `${key}=${String(value)}`)
    .join(" ");
  return escapeHtml(params.length === 0 ? diagnostic.code : `${diagnostic.code} ${params}`);
}

function htmlResponse(
  body: Uint8Array,
  status: number,
  headers: Readonly<Record<string, string>>,
  head: boolean,
): Response {
  return new Response(head ? null : new Uint8Array(body).buffer, {
    status,
    headers: {
      ...headers,
      "content-type": "text/html; charset=utf-8",
      "content-length": String(body.byteLength),
      "cache-control": "no-store",
    },
  });
}

/**
 * The failure document (HTTP 500): the mount shows the server-written code, no authored or
 * release module is referenced, and the shell module follows the release feed from the failure's
 * cursor and reloads on the first newer promotion. `bootstrap` carries `selection.failure`.
 */
export function bootstrapFailureDocument(
  bootstrap: ProjectBrowserBootstrapV1,
  shell: ProjectShellAssets,
  headers: Readonly<Record<string, string>> = {},
): Response {
  const owned = ownProjectBrowserBootstrapV1(bootstrap);
  if (owned.selection?.kind !== "failure")
    throw new TypeError("failure document requires a failure selection");
  const body = shell.document({
    bootstrap: owned,
    inert: false,
    mountHtml: `<p data-bootstrap-failure>${failureText(owned.selection.failure.diagnostic)}</p>`,
  });
  return htmlResponse(body, 500, headers, false);
}

/**
 * A document request whose host-authorized reload target is missing or ended. No release
 * is substituted and the browser's exact-reload capsule stays untouched; the page shows the code
 * and runs no script (the browser shell owns the browser half of this refusal).
 */
export function bootstrapRefusedDocument(
  refusal: ProjectBootstrapRefusalV1,
  status: number,
  headers: Readonly<Record<string, string>> = {},
): Response {
  const record = JSON.stringify(refusal).replace(/</gu, "\\u003c");
  const body = encoder.encode(
    '<!doctype html><html><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Karst</title></head>' +
      `<body><main data-bootstrap-failure><p>${failureText(refusal.diagnostic)}</p></main>` +
      `<script type="application/json" data-bootstrap-refusal-record>${record}</script>` +
      "</body></html>",
  );
  return htmlResponse(body, status, headers, false);
}
