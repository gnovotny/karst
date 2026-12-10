// @vitest-environment jsdom
import * as hashing from "@karst/crypto";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  asReleaseImageId,
  NATIVE_ROUTER_LEAVE_HOOK_KEY,
  type NativeRouterLeaveHook,
} from "@karst/atlas";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PUBLIC_ENVIRONMENT_GLOBAL,
  PUBLIC_ENVIRONMENT_READ,
} from "@karst/nf-core/public-environment";

import {
  PROJECT_BOOTSTRAP_SELECTOR,
  PROJECT_APPLICATION_MOUNT_SELECTOR,
  PROJECT_SHELL_END_SELECTOR,
  acceptBootstrapShell,
  acceptBootstrapTerminal,
  awaitShellParsed,
  bootstrapIncompleteDiagnostic,
  bootstrapNotAcceptedDiagnostic,
  discardServerRenderedRoot,
  guardDocumentNavigation,
  installPublicEnvironment,
  installTerminalGuard,
  observeHydrationRecovery,
  readProjectBootstrapShell,
  readProjectBootstrapTerminal,
} from "../src/project-bootstrap";
import {
  BOOTSTRAP_RENDER_ID_V1,
  PROJECT_BOOTSTRAP_ATTEMPT_HEADER,
  PROJECT_BOOTSTRAP_RECOVERY_PATH,
  grantDigest,
  ownBootstrapShellGrantV1,
  ownProjectBrowserBootstrapV1,
} from "../src/project-bootstrap-protocol";
import {
  createProjectBrowserClient,
  type PreparedProjectRelease,
  type ProjectBootstrapGate,
} from "../src/project-browser-client";
import {
  PROJECT_BROWSER_PATHS_V1,
  PROJECT_BROWSER_PROJECT_HEADER,
  PROJECT_BROWSER_PUBLICATION_HEADER,
  PROJECT_BROWSER_REVISION_HEADER,
  PROJECT_BROWSER_STYLESHEET_HEADER,
  PROJECT_BROWSER_DIAGNOSTIC_PATH,
  PROJECT_BROWSER_VERSION_HEADER,
  type ProjectBrowserReleaseV1,
} from "../src/project-browser-protocol";
import {
  createProjectBrowserTransport,
  ProjectUiRecoveryUnavailableErrorV1,
  type ProjectBrowserTransport,
} from "../src/project-browser-transport";
import { ProjectShellAssets } from "../src/project-shell-assets";

const HEX32 = (fill: string): string => fill.repeat(CANONICAL_DIGEST_HEX_LENGTH);
const ATTEMPT_ID = `pba1_${HEX32("a")}` as const;
const BROWSER_CLIENT_ID = `pbc1_${HEX32("b")}` as const;
const STYLESHEET_PATH = `/__karst/stylesheet/input/b3:${HEX32("0")}`;

const RELEASE: ProjectBrowserReleaseV1 = Object.freeze({
  projectId: `npr2_b3:${HEX32("1")}` as const,
  versionId: `b3:${HEX32("2")}` as const,
  publicationRef: `pp1_b3:${HEX32("4")}` as const,
  revision: Object.freeze({
    path: "/assets/client-revision.json",
    digest: `b3:${HEX32("f")}` as const,
    bytes: 16,
    mediaType: "application/json" as const,
  }),
  stylesheet: Object.freeze({
    path: STYLESHEET_PATH,
    digest: `b3:${HEX32("0")}` as const,
    bytes: 16,
    mediaType: "text/css" as const,
  }),
});

function rawGrant(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    revision: 1,
    kind: "bootstrap-shell-grant",
    attemptId: ATTEMPT_ID,
    browserClientId: BROWSER_CLIENT_ID,
    release: RELEASE,
    cursor: { epoch: "e1", seq: 3 },
    releaseImageId: asReleaseImageId(`b3:${HEX32("c")}`),
    uiPlanDigest: `b3:${HEX32("d")}`,
    clientScopeEpoch: `cse1_b3:${HEX32("e")}`,
    route: { pathname: "/", search: "", routeId: null },
    hydration: { renderId: BOOTSTRAP_RENDER_ID_V1, clientOnlySlots: [], derivedRegions: [] },
    ...overrides,
  };
}
const DIGEST = grantDigest(ownBootstrapShellGrantV1(rawGrant()));
const witness = (overrides: Record<string, unknown> = {}) => ({
  revision: 1,
  kind: "bootstrap-terminal-witness",
  attemptId: ATTEMPT_ID,
  grantDigest: DIGEST,
  outcome: "complete",
  failedBoundaries: [],
  ...overrides,
});
const refusal = (overrides: Record<string, unknown> = {}) => ({
  revision: 1,
  kind: "bootstrap-refusal",
  attemptId: ATTEMPT_ID,
  grantDigest: DIGEST,
  boundary: null,
  diagnostic: {
    code: "KST_SSR_REFUSED_AFTER_SHELL",
    fault: "user",
    repairId: "fix-ssr-render",
    params: {
      cause: "KST_ACTION_DURING_RENDER",
      causeRepairId: "move-managed-operation-out-of-render",
    },
  },
  ...overrides,
});

function bootstrap(selection: unknown): Record<string, unknown> {
  return {
    revision: 2,
    browserOrigin: window.location.origin,
    browserClientId: BROWSER_CLIENT_ID,
    paths: PROJECT_BROWSER_PATHS_V1,
    bounds: {
      sseMaxEventBytes: 32_768,
      sseMaxFieldBytes: 32_768,
      immutableCacheEntries: 2,
      immutableCacheBytes: 1_024,
      immutableAssetBytes: 512,
    },
    ...(selection === "none" ? {} : { selection }),
  };
}

const json = (attribute: string, value: unknown): string =>
  `<script type="application/json" ${attribute}>${typeof value === "string" ? value : JSON.stringify(value)}</script>`;

/**
 * The gateway's document shape: head link and bootstrap carrier, then the mount with the
 * root, then the body-level carriers (witness, refusal).
 */
function load(input: {
  selection?: unknown;
  witness?: unknown;
  refusal?: unknown;
  root?: string | null;
  link?: string | null;
  after?: string;
}): void {
  const link = input.link === undefined ? STYLESHEET_PATH : input.link;
  document.head.innerHTML =
    (link === null ? "" : `<link rel="stylesheet" data-release-stylesheet href="${link}">`) +
    json(
      "data-project-bootstrap",
      bootstrap(
        input.selection === undefined ? { kind: "ssr", grant: rawGrant() } : input.selection,
      ),
    );
  const root =
    input.root === undefined
      ? `<div data-ssr-root><h1 id="label">v1</h1></div>`
      : (input.root ?? "");
  document.body.innerHTML =
    `<div data-project-application>${root}</div>` +
    (input.witness === undefined
      ? json("data-bootstrap-witness", witness())
      : input.witness === null
        ? ""
        : json("data-bootstrap-witness", input.witness)) +
    (input.refusal === undefined ? "" : json("data-bootstrap-refusal", input.refusal)) +
    (input.after ?? "");
}

/** Shell, then (for a hydrating shell) terminal classification, as the document start runs them. */
const classify = () => {
  const shell = acceptBootstrapShell(readProjectBootstrapShell(document));
  return shell?.kind === "hydrating"
    ? acceptBootstrapTerminal(shell.grant, readProjectBootstrapTerminal(document))
    : shell;
};

function mockNavigationView(initialPath = "/") {
  let href = new URL(initialPath, window.location.origin).href;
  const assign = vi.fn((_target: string | URL) => undefined);
  const replace = vi.fn((_target: string | URL) => undefined);
  const reload = vi.fn(() => undefined);
  const location = {
    get href() {
      return href;
    },
    get origin() {
      return new URL(href).origin;
    },
    assign,
    replace,
    reload,
  } as unknown as Location;
  const view = {
    location,
    history: window.history,
    document,
    addEventListener: window.addEventListener.bind(window),
    removeEventListener: window.removeEventListener.bind(window),
  } as unknown as Window;
  return {
    view,
    assign,
    replace,
    reload,
    setHref(next: string) {
      href = new URL(next, href).href;
    },
  };
}

function deferredPromise<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  window.history.replaceState(null, "", "/");
  delete (document as { readyState?: unknown }).readyState;
  delete (window as { _$HY?: unknown })._$HY;
});

describe("installPublicEnvironment", () => {
  const BOUNDS = {
    sseMaxEventBytes: 32_768,
    sseMaxFieldBytes: 32_768,
    immutableCacheEntries: 2,
    immutableCacheBytes: 1_024,
    immutableAssetBytes: 512,
  };
  const bootstrapWith = (publicEnvironment?: Readonly<Record<string, string>>) =>
    ownProjectBrowserBootstrapV1({
      revision: 2,
      browserOrigin: "http://127.0.0.1:4411",
      browserClientId: BROWSER_CLIENT_ID,
      paths: PROJECT_BROWSER_PATHS_V1,
      bounds: BOUNDS,
      ...(publicEnvironment === undefined ? {} : { publicEnvironment }),
    });

  it("publishes the document's known public environment where compiled reads find it, frozen; an unknown one installs nothing", () => {
    const view = window as unknown as Record<symbol, unknown>;
    try {
      installPublicEnvironment(window, bootstrapWith({ PUBLIC_DOCS_URL: "https://docs.example" }));
      expect(view[PUBLIC_ENVIRONMENT_GLOBAL]).toEqual({ PUBLIC_DOCS_URL: "https://docs.example" });
      expect(Object.isFrozen(view[PUBLIC_ENVIRONMENT_GLOBAL])).toBe(true);
      // The compiled read of `import.meta.env.PUBLIC_DOCS_URL` and of a computed non-public name.
      expect(window.eval(`${PUBLIC_ENVIRONMENT_READ}.PUBLIC_DOCS_URL`)).toBe(
        "https://docs.example",
      );
      expect(window.eval(`${PUBLIC_ENVIRONMENT_READ}[["SEC", "RET"].join("")]`)).toBeUndefined();
      delete view[PUBLIC_ENVIRONMENT_GLOBAL];
      // Known empty is installed; unknown (the field absent) installs nothing.
      installPublicEnvironment(window, bootstrapWith({}));
      expect(view[PUBLIC_ENVIRONMENT_GLOBAL]).toEqual({});
      expect(Object.isFrozen(view[PUBLIC_ENVIRONMENT_GLOBAL])).toBe(true);
      delete view[PUBLIC_ENVIRONMENT_GLOBAL];
      installPublicEnvironment(window, bootstrapWith());
      expect(Object.hasOwn(view, PUBLIC_ENVIRONMENT_GLOBAL)).toBe(false);
    } finally {
      delete view[PUBLIC_ENVIRONMENT_GLOBAL];
    }
  });

  it("installs a release's known values; other values after a release was admitted are installed too and reported as replaced", () => {
    const view: Record<symbol, unknown> = {};
    // A document served while the project was starting: unknown, nothing installed, and its own
    // issued release (`undefined`) and a delivery without values (`null`) stay unknown.
    const environment = installPublicEnvironment(view, bootstrapWith());
    expect(environment.admit(undefined)).toBe("unknown");
    expect(environment.admit(null)).toBe("unknown");
    expect(Object.hasOwn(view, PUBLIC_ENVIRONMENT_GLOBAL)).toBe(false);
    const carried = Object.freeze({ PUBLIC_DOCS_URL: "https://docs.example" });
    expect(environment.admit(carried)).toBe("admitted");
    expect(view[PUBLIC_ENVIRONMENT_GLOBAL]).toBe(carried);
    // Same values, another delivery: the installed object stays.
    expect(environment.admit(Object.freeze({ PUBLIC_DOCS_URL: "https://docs.example" }))).toBe(
      "admitted",
    );
    expect(view[PUBLIC_ENVIRONMENT_GLOBAL]).toBe(carried);
    // Other values: a new object is installed, and the caller is told running code may hold the old one.
    const edited = Object.freeze({ PUBLIC_DOCS_URL: "https://edited.example" });
    expect(environment.admit(edited)).toBe("replaced");
    expect(view[PUBLIC_ENVIRONMENT_GLOBAL]).toBe(edited);
    // The page followed: the same values again are admitted, and none is a replacement too.
    expect(environment.admit(Object.freeze({ PUBLIC_DOCS_URL: "https://edited.example" }))).toBe(
      "admitted",
    );
    const none = Object.freeze({});
    expect(environment.admit(none)).toBe("replaced");
    expect(view[PUBLIC_ENVIRONMENT_GLOBAL]).toBe(none);
    // Unknown after a release ran: neither admitted nor installed.
    expect(environment.admit(null)).toBe("unknown");
    expect(view[PUBLIC_ENVIRONMENT_GLOBAL]).toBe(none);
  });

  it("restores the object a replacement replaced, so the same delivery is a replacement again", () => {
    const view: Record<symbol, unknown> = {};
    const environment = installPublicEnvironment(view, bootstrapWith({}));
    // The document's own issued release runs under the bootstrap's known values, empty included.
    expect(environment.admit(undefined)).toBe("admitted");
    const installed = view[PUBLIC_ENVIRONMENT_GLOBAL];
    expect(installed).toEqual({});
    const edited = Object.freeze({ PUBLIC_DOCS_URL: "https://docs.example" });
    expect(environment.admit(edited)).toBe("replaced");
    expect(view[PUBLIC_ENVIRONMENT_GLOBAL]).toBe(edited);
    // The page neither followed nor reloaded: its code holds the first object.
    environment.restore();
    expect(view[PUBLIC_ENVIRONMENT_GLOBAL]).toBe(installed);
    environment.restore();
    expect(view[PUBLIC_ENVIRONMENT_GLOBAL]).toBe(installed);
    expect(environment.admit(edited)).toBe("replaced");
    // An admission that replaced nothing leaves nothing to restore.
    expect(environment.admit(edited)).toBe("admitted");
    environment.restore();
    expect(view[PUBLIC_ENVIRONMENT_GLOBAL]).toBe(edited);
  });
});

describe("acceptBootstrapShell / acceptBootstrapTerminal", () => {
  it("accepts a bound grant and witness and removes each carrier when its phase reads it", () => {
    load({});
    const parsed = readProjectBootstrapShell(document);
    expect(document.querySelectorAll("head script").length).toBe(0);
    expect(document.querySelectorAll("body script").length).toBe(1);
    expect(parsed.ssrRoot?.querySelector("#label")?.textContent).toBe("v1");
    expect(parsed.releaseStylesheet?.getAttribute("href")).toBe(STYLESHEET_PATH);
    const shell = acceptBootstrapShell(parsed);
    expect(shell).toMatchObject({ kind: "hydrating", grant: { attemptId: ATTEMPT_ID } });
    const terminal = readProjectBootstrapTerminal(document);
    expect(document.querySelectorAll("script").length).toBe(0);
    expect(acceptBootstrapTerminal(ownBootstrapShellGrantV1(rawGrant()), terminal)).toMatchObject({
      kind: "accepted",
      grant: { attemptId: ATTEMPT_ID },
      witness: { grantDigest: DIGEST, outcome: "complete" },
    });
  });

  it("finds the same SSR root, body carriers and navigation fence after the Helm chrome adopts the mount", () => {
    load({
      root: "<div data-ssr-root><div data-project-application>authored lookalike</div></div>",
    });
    const mount = document.querySelector<HTMLElement>(PROJECT_APPLICATION_MOUNT_SELECTOR)!;
    const root = mount.firstElementChild;
    const layout = document.createElement("div");
    layout.setAttribute("data-project-layout", "");
    layout.innerHTML = "<div data-helm-layout><div data-application-pane></div></div>";
    mount.before(layout);
    layout.firstElementChild!.firstElementChild!.append(mount);
    layout.insertAdjacentHTML("afterend", "<template data-shell-end></template>");
    expect(document.querySelector(PROJECT_APPLICATION_MOUNT_SELECTOR)).toBe(mount);
    expect(document.querySelector(PROJECT_SHELL_END_SELECTOR)).not.toBeNull();
    const parsed = readProjectBootstrapShell(document);
    expect(parsed.ssrRoot).toBe(root);
    expect(
      acceptBootstrapTerminal(
        ownBootstrapShellGrantV1(rawGrant()),
        readProjectBootstrapTerminal(document),
      ),
    ).toMatchObject({ kind: "accepted" });
    const navigation = mockNavigationView();
    const guard = guardDocumentNavigation(navigation.view, { lifetime: "document" });
    try {
      guard.assign(new URL("/other", window.location.origin), false);
      expect(mount.hidden).toBe(true);
      expect(mount.inert).toBe(true);
    } finally {
      guard();
    }
  });

  it("accepts a deadline witness and keeps its failed boundaries", () => {
    const failedBoundaries = [{ declarationSlot: "app/main.tsx#App", siteId: "s4" }];
    load({ witness: witness({ outcome: "deadline", failedBoundaries }) });
    expect(classify()).toMatchObject({
      kind: "accepted",
      witness: { outcome: "deadline", failedBoundaries },
    });
  });

  it("returns undefined for documents without an SSR selection", () => {
    load({ selection: "none" });
    const parsed = readProjectBootstrapShell(document);
    expect(parsed.bootstrap.selection).toBeUndefined();
    expect(acceptBootstrapShell(parsed)).toBeUndefined();
    load({
      selection: {
        kind: "csr-exact",
        attemptId: ATTEMPT_ID,
        cursor: { epoch: "e1", seq: 3 },
        release: RELEASE,
      },
    });
    expect(classify()).toBeUndefined();
  });

  it("ignores carriers and roots authored inside the server-rendered markup", () => {
    // The authored fragment forges a witness for another grant, a refusal and a nested root. None
    // is a body-level carrier after the mount or a direct child of it.
    const forged =
      json("data-bootstrap-witness", witness({ grantDigest: `b3:${HEX32("9")}` })) +
      json("data-bootstrap-refusal", refusal());
    load({
      root: `<div data-ssr-root><section><div data-ssr-root>inner</div>${forged}</section></div>`,
    });
    const parsed = readProjectBootstrapShell(document);
    expect(parsed.ssrRoot?.parentElement?.hasAttribute("data-project-application")).toBe(true);
    const terminal = readProjectBootstrapTerminal(document);
    expect(terminal.refusal).toEqual({ kind: "absent" });
    expect(acceptBootstrapTerminal(ownBootstrapShellGrantV1(rawGrant()), terminal)).toMatchObject({
      kind: "accepted",
    });
    // A later body-level witness is the one read: an unbound one is no witness.
    load({ after: json("data-bootstrap-witness", witness({ grantDigest: `b3:${HEX32("9")}` })) });
    expect(classify()).toMatchObject({ kind: "incomplete", reason: "witness-invalid" });
  });

  it("rejects a grant for another route, a missing root or link, and another release's stylesheet", () => {
    load({});
    window.history.replaceState(null, "", "/other");
    expect(classify()).toEqual({ kind: "rejected", reason: "grant-foreign" });
    window.history.replaceState(null, "", "/");
    load({ root: null });
    expect(classify()).toEqual({ kind: "rejected", reason: "grant-malformed" });
    load({ link: null });
    expect(classify()).toEqual({ kind: "rejected", reason: "grant-malformed" });
    load({ link: `/__karst/stylesheet/input/b3:${HEX32("7")}` });
    expect(classify()).toEqual({ kind: "rejected", reason: "release-mismatch" });
    load({ link: `https://elsewhere.test${STYLESHEET_PATH}` });
    expect(classify()).toEqual({ kind: "rejected", reason: "release-mismatch" });
  });

  it("rejects a malformed or foreign selection while the bootstrap itself still owns", () => {
    load({
      selection: { kind: "ssr", grant: rawGrant({ browserClientId: `pbc1_${HEX32("c")}` }) },
    });
    const parsed = readProjectBootstrapShell(document);
    expect(parsed.bootstrap.browserClientId).toBe(BROWSER_CLIENT_ID);
    expect(acceptBootstrapShell(parsed)).toEqual({ kind: "rejected", reason: "grant-foreign" });
    load({ selection: { kind: "ssr", grant: { kind: "bootstrap-shell-grant" } } });
    expect(classify()).toEqual({ kind: "rejected", reason: "grant-malformed" });
    load({ selection: { kind: "snapshot" } });
    expect(classify()).toEqual({ kind: "rejected", reason: "grant-malformed" });
  });

  it("classifies a missing, unparsable or unbound witness as incomplete", () => {
    load({ witness: null });
    expect(classify()).toMatchObject({ kind: "incomplete", reason: "witness-missing" });
    load({ witness: "{not json" });
    expect(classify()).toMatchObject({ kind: "incomplete", reason: "witness-invalid" });
    load({ witness: witness({ attemptId: `pba1_${HEX32("5")}` }) });
    expect(classify()).toMatchObject({ kind: "incomplete", reason: "witness-invalid" });
    load({ witness: witness({ outcome: "bogus" }) });
    expect(classify()).toMatchObject({ kind: "incomplete", reason: "witness-invalid" });
  });

  it("refuses on a bound refusal record and treats an unbound one as no witness", () => {
    load({ witness: null, refusal: refusal() });
    expect(classify()).toMatchObject({
      kind: "refused",
      refusal: {
        diagnostic: {
          code: "KST_SSR_REFUSED_AFTER_SHELL",
          params: { cause: "KST_ACTION_DURING_RENDER" },
        },
      },
    });
    load({ witness: null, refusal: refusal({ grantDigest: `b3:${HEX32("9")}` }) });
    expect(classify()).toMatchObject({ kind: "incomplete", reason: "witness-invalid" });
    load({ refusal: "{" });
    expect(classify()).toMatchObject({ kind: "incomplete", reason: "witness-invalid" });
  });
});

describe("authored innerHTML cannot swallow the head bootstrap carrier or shell module", () => {
  // Solid SSR emits authored `innerHTML` raw. Each of these, left unterminated inside the SSR
  // root, puts the HTML parser into a tokenizer state (RAWTEXT/PLAINTEXT/script-data/bogus-comment)
  // that consumes everything after it as that element's own text, up to end-of-document: any
  // `<script>` and markup that follows in the BODY is swallowed with it.
  const swallowingPayloads: readonly string[] = ["<textarea>", "<!--", "<plaintext>", "<script>"];

  it.each(swallowingPayloads)(
    "keeps the head carrier and module reachable although %j swallows the rest of the body",
    async (payload) => {
      const shell = new ProjectShellAssets({
        javascript: new TextEncoder().encode("globalThis.__karstShellBooted=true;"),
        stylesheet: new TextEncoder().encode("[inert]{cursor:progress}"),
        uiStylesheet: new TextEncoder().encode("[data-helm]{display:block}"),
        graphJavascript: new TextEncoder().encode("export class Graph {}"),
        highlighterJavascript: new TextEncoder().encode(
          "export async function highlightCode(){return '<pre>test</pre>'}",
        ),
        sansFontLatin: new Uint8Array([1]),
        sansFontLatinExt: new Uint8Array([2]),
        programRuntimeJavascript: new TextEncoder().encode(
          "export async function mountProgramClient(){return{ok:false,diagnostics:[]}}",
        ),
      });
      const bytes = shell.document({
        bootstrap: ownProjectBrowserBootstrapV1(bootstrap({ kind: "ssr", grant: rawGrant() })),
        inert: true,
        headHtml: `<link rel="stylesheet" data-release-stylesheet href="${STYLESHEET_PATH}">`,
        mountHtml: `<div data-app-host data-app-mount data-ssr-root><div _hk="t0">${payload}</div></div>`,
        carriers: [{ attribute: "data-bootstrap-witness", value: witness() }],
      });
      const html = new TextDecoder().decode(bytes);
      // No @types/jsdom in the workspace (see project-browser.test.ts for the same pattern).
      const { JSDOM } = (await import("jsdom" as string)) as {
        JSDOM: new (html: string, options?: { url?: string }) => { window: { document: Document } };
      };
      const { document: parsedDocument } = new JSDOM(html, { url: window.location.href }).window;

      // The head carrier and the shell module both parsed and closed before the swallowing markup
      // was ever reached, so neither is lost.
      const bootstrapElement = parsedDocument.querySelector(PROJECT_BOOTSTRAP_SELECTOR);
      expect(bootstrapElement).not.toBeNull();
      expect(bootstrapElement?.parentElement?.tagName).toBe("HEAD");
      const moduleElement = parsedDocument.querySelector("head > script[type='module']");
      expect(moduleElement).not.toBeNull();
      // Helm element sits in the Helm aside before the mount, so the standalone
      // panel stays reachable.
      const helmElement = parsedDocument.querySelector(
        "body > aside[data-helm-shell] > [data-helm]",
      );
      expect(helmElement).not.toBeNull();
      const mountElement = parsedDocument.querySelector("[data-app-mount]");
      expect(mountElement).not.toBeNull();
      expect(helmElement!.compareDocumentPosition(mountElement!) & 4).toBe(4);

      // The body-level witness carrier, which sits after the swallowed markup, is gone: the shell
      // must classify this as `incomplete`, never silently accept a document it cannot boot.
      const accepted = acceptBootstrapShell(readProjectBootstrapShell(parsedDocument));
      if (accepted?.kind !== "hydrating") throw new Error("expected a hydrating shell");
      const terminal = readProjectBootstrapTerminal(parsedDocument);
      expect(terminal.witness).toEqual({ kind: "absent" });
      expect(acceptBootstrapTerminal(accepted.grant, terminal)).toMatchObject({
        kind: "incomplete",
        reason: "witness-missing",
      });
    },
  );

  it.each(swallowingPayloads)(
    "the render's head markup closes <head> after the carrier and module, so %j in it swallows neither",
    async (payload) => {
      const shell = new ProjectShellAssets({
        javascript: new TextEncoder().encode("globalThis.__karstShellBooted=true;"),
        stylesheet: new TextEncoder().encode("[inert]{cursor:progress}"),
        uiStylesheet: new TextEncoder().encode("[data-helm]{display:block}"),
        graphJavascript: new TextEncoder().encode("export class Graph {}"),
        highlighterJavascript: new TextEncoder().encode(
          "export async function highlightCode(){return '<pre>test</pre>'}",
        ),
        sansFontLatin: new Uint8Array([1]),
        sansFontLatinExt: new Uint8Array([2]),
        programRuntimeJavascript: new TextEncoder().encode(
          "export async function mountProgramClient(){return{ok:false,diagnostics:[]}}",
        ),
      });
      // The streamed SSR document's start, as `ssrDocumentStart` writes it.
      const html =
        shell.start({
          bootstrap: ownProjectBrowserBootstrapV1(bootstrap({ kind: "ssr", grant: rawGrant() })),
          inert: true,
          moduleAsync: true,
          headHtml: `<link rel="stylesheet" data-release-stylesheet href="${STYLESHEET_PATH}">`,
          renderedHeadHtml: `<meta name="description" content="d" data-dh="meta:name:description">${payload}`,
        }) +
        `<div data-app-host data-app-mount data-ssr-root><div _hk="t0"></div></div>` +
        shell.mountEnd() +
        shell.end();
      const { JSDOM } = (await import("jsdom" as string)) as {
        JSDOM: new (html: string, options?: { url?: string }) => { window: { document: Document } };
      };
      const { document: parsedDocument } = new JSDOM(html, { url: window.location.href }).window;
      const carrier = parsedDocument.querySelector(PROJECT_BOOTSTRAP_SELECTOR);
      const module = parsedDocument.querySelector("head > script[type='module']");
      const description = parsedDocument.querySelector("head > meta[name='description']");
      expect(carrier?.parentElement?.tagName).toBe("HEAD");
      expect(module).not.toBeNull();
      expect(description).not.toBeNull();
      expect(carrier!.compareDocumentPosition(description!) & 4).toBe(4);
      expect(module!.compareDocumentPosition(description!) & 4).toBe(4);
    },
  );
});

describe("streamed document phases", () => {
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  let readyState: DocumentReadyState = "complete";
  /** jsdom finished parsing long ago; these tests replay a document that is still streaming. */
  const streaming = (): void => {
    readyState = "loading";
    Object.defineProperty(document, "readyState", { configurable: true, get: () => readyState });
  };
  const parsed = (): void => {
    readyState = "interactive";
    document.dispatchEvent(new Event("DOMContentLoaded", { bubbles: true }));
  };
  /** The kernel's fragment ledger: `hold` marks a still-pending declaration held (`s = 3`). */
  /** A fake kernel ledger; returns the decisions it received, `hold:<id>` or `reject:<id>`. */
  function ledger(records: Record<string, { s: number }>): string[] {
    const decisions: string[] = [];
    const decide = (kind: "hold" | "reject", state: number) => (id: string) => {
      const record = records[`${id}_fr`];
      if (record === undefined || record.s) return false;
      decisions.push(`${kind}:${id}`);
      record.s = state;
      return true;
    };
    (window as unknown as { _$HY: unknown })._$HY = {
      r: records,
      fr: { hold: decide("hold", 3), reject: decide("reject", 2) },
    };
    return decisions;
  }
  const grant = () => ownBootstrapShellGrantV1(rawGrant());

  it("waits for the shell-end marker after the mount, or for parsing to finish", async () => {
    streaming();
    document.body.innerHTML = "<div data-project-application><div data-ssr-root></div></div>";
    let done = false;
    const shell = awaitShellParsed(document).then(() => {
      done = true;
    });
    await tick();
    expect(done).toBe(false);
    // Markup inside the root is no marker.
    document.querySelector("[data-ssr-root]")!.innerHTML = "<template data-shell-end></template>";
    await tick();
    expect(done).toBe(false);
    document.body.insertAdjacentHTML("beforeend", "<template data-shell-end></template>");
    await shell;
    readyState = "complete";
    document.body.innerHTML = "<div data-project-application></div>";
    await expect(awaitShellParsed(document)).resolves.toBeUndefined();
  });

  it("a refused document holds every unsettled fragment before Solid's own DOMContentLoaded sweep", async () => {
    load({ witness: null, refusal: refusal() });
    streaming();
    const records = { t0_fr: { s: 0 }, t1_fr: { s: 1 }, t2_fr: { s: 0 } };
    const held = ledger(records);
    const guard = installTerminalGuard(document, grant());
    guard.rootMounted();
    // Solid's listener sits on the document itself; the guard's window capture listener runs first.
    let seenBySweep: unknown;
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        seenBySweep = Object.fromEntries(
          Object.entries(records).map(([key, value]) => [key, value.s]),
        );
      },
      { once: true },
    );
    parsed();
    await expect(guard.outcome).resolves.toMatchObject({
      kind: "refused",
      refusal: {
        diagnostic: {
          code: "KST_SSR_REFUSED_AFTER_SHELL",
          params: { cause: "KST_ACTION_DURING_RENDER" },
        },
      },
    });
    expect(held).toEqual(["hold:t0", "hold:t2"]);
    expect(seenBySweep).toEqual({ t0_fr: 3, t1_fr: 1, t2_fr: 3 });
  });

  it("a complete witness over an unsettled fragment is incomplete, and the fragment is held", async () => {
    load({});
    streaming();
    const held = ledger({ t0_fr: { s: 0 } });
    const guard = installTerminalGuard(document, grant());
    guard.rootMounted();
    parsed();
    await expect(guard.outcome).resolves.toMatchObject({
      kind: "incomplete",
      reason: "fragments-unsettled",
    });
    expect(held).toEqual(["hold:t0"]);
  });

  it("a deadline witness rejects every pending fragment as server-failed, before Solid's sweep and after a late boot alike", async () => {
    load({ witness: witness({ outcome: "deadline" }) });
    streaming();
    const records = { t0_fr: { s: 0 }, t1_fr: { s: 1 }, t2_fr: { s: 0 } };
    const early = ledger(records);
    const armed = installTerminalGuard(document, grant());
    armed.rootMounted();
    let seenBySweep: unknown;
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        seenBySweep = Object.fromEntries(
          Object.entries(records).map(([key, value]) => [key, value.s]),
        );
      },
      { once: true },
    );
    parsed();
    await expect(armed.outcome).resolves.toMatchObject({
      kind: "accepted",
      witness: { outcome: "deadline" },
    });
    expect(early).toEqual(["reject:t0", "reject:t2"]);
    // Solid's own sweep finds them already rejected and leaves them alone.
    expect(seenBySweep).toEqual({ t0_fr: 2, t1_fr: 1, t2_fr: 2 });
    // Hydrated after parsing (Solid never armed its sweep): the same decision, still accepted.
    load({ witness: witness({ outcome: "deadline" }) });
    readyState = "complete";
    const late = ledger({ t0_fr: { s: 0 } });
    const guard = installTerminalGuard(document, grant());
    guard.rootMounted();
    await expect(guard.outcome).resolves.toMatchObject({
      kind: "accepted",
      witness: { outcome: "deadline" },
    });
    expect(late).toEqual(["reject:t0"]);
  });

  it("settles only after the root pass, or on the records alone when hydration was abandoned", async () => {
    load({ witness: null });
    const held = ledger({ t0_fr: { s: 0 } });
    const guard = installTerminalGuard(document, grant());
    let settled = false;
    void guard.outcome.then(() => {
      settled = true;
    });
    await tick();
    expect(settled).toBe(false);
    guard.rootMounted();
    await expect(guard.outcome).resolves.toMatchObject({
      kind: "incomplete",
      reason: "witness-missing",
    });
    expect(held).toEqual(["hold:t0"]);
    load({ witness: null });
    const untouched = ledger({ t0_fr: { s: 0 } });
    const abandoned = installTerminalGuard(document, grant());
    abandoned.abandon();
    await expect(abandoned.outcome).resolves.toMatchObject({
      kind: "incomplete",
      reason: "witness-missing",
    });
    expect(untouched).toEqual([]);
  });

  it("Router-eligible anchor clicks and pushState to another URL become document navigations", () => {
    document.body.innerHTML =
      '<div data-project-application><a id="go" href="/about">about</a>' +
      '<a id="tab" href="/about" target="_blank">tab</a></div>';
    const routerSaw: boolean[] = [];
    const router = (event: Event): void => {
      routerSaw.push(event.defaultPrevented);
      event.preventDefault();
    };
    document.addEventListener("click", router);
    try {
      const release = guardDocumentNavigation(window);
      document.getElementById("go")!.click();
      document.getElementById("tab")!.click();
      // The Router skips a prevented click; the guard assigned the location instead.
      expect(routerSaw).toEqual([true, false]);
      // jsdom does not load another document, so an assigned navigation leaves the URL in place.
      window.history.pushState(null, "", "/elsewhere");
      expect(window.location.pathname).toBe("/");
      // The Router's own same-URL state write passes through.
      window.history.replaceState({ depth: 1 }, "");
      expect(window.history.state).toEqual({ depth: 1 });
      release();
      window.history.pushState(null, "", "/elsewhere");
      expect(window.location.pathname).toBe("/elsewhere");
      document.getElementById("go")!.click();
      expect(routerSaw).toEqual([true, false, false]);
    } finally {
      document.removeEventListener("click", router);
    }
  });
});

describe("unaccepted bootstrap Router leave hook", () => {
  it("document lifetime keeps the Router leave hook active through the page lifetime", () => {
    const navigation = mockNavigationView();
    const events: string[] = [];
    const release = guardDocumentNavigation(navigation.view, {
      lifetime: "document",
      onBeforeNavigation: () => {
        events.push("fence");
      },
    });
    const hooks = navigation.view as unknown as Record<symbol, NativeRouterLeaveHook | undefined>;
    const hook = hooks[Symbol.for(NATIVE_ROUTER_LEAVE_HOOK_KEY)]!;
    expect(typeof hook).toBe("function");
    const slot: {
      current?: {
        confirm(to: string | number, options?: object): boolean;
        subscribe(l: unknown): () => void;
      };
    } = {};
    const routerHistory = { utils: { beforeLeave: slot } };
    const asked: unknown[] = [];
    const subscribed: unknown[] = [];
    const config = hook(
      { routes: [] },
      () => routerHistory,
      () => ({
        subscribe: (listener: unknown) => {
          subscribed.push(listener);
          return () => undefined;
        },
        confirm: (to: unknown) => {
          asked.push(to);
          return true;
        },
      }),
    );
    // Exactly the Router's own default: a browser history with scroll restoration.
    expect(config).toEqual({ routes: [], history: routerHistory, scrollRestoration: true });
    const guard = slot.current!;
    // Another URL: cancelled (the location is assigned instead); the Router's own guard is not asked.
    expect(guard.confirm("/about")).toBe(false);
    expect(guard.confirm("/about", { replace: true })).toBe(false);
    expect(asked).toEqual([]);
    expect(events).toEqual(["fence", "fence"]);
    expect(navigation.assign).toHaveBeenCalledWith(`${window.location.origin}/about`);
    expect(navigation.replace).toHaveBeenCalledWith(`${window.location.origin}/about`);
    // The same document (a hash) and history deltas stay with the Router's own guard.
    expect(guard.confirm("/#top")).toBe(true);
    expect(guard.confirm(-1)).toBe(true);
    guard.subscribe("listener");
    expect(subscribed).toEqual(["listener"]);
    release();
    expect(hooks[Symbol.for(NATIVE_ROUTER_LEAVE_HOOK_KEY)]).toBeUndefined();
    expect(guard.confirm("/about")).toBe(true);
    expect(asked).toEqual(["/#top", -1, "/about"]);
  });
});

describe("document-lifetime navigation guard", () => {
  it("turns route-changing links and history writes into fenced document navigations", () => {
    document.body.innerHTML =
      '<div data-project-application><a id="go" href="/about">about</a></div>';
    const mount = document.querySelector<HTMLElement>("div[data-project-application]")!;
    const navigation = mockNavigationView();
    const events: string[] = [];
    navigation.assign.mockImplementation((target) => {
      events.push(`assign:${target}:${mount.hidden}:${mount.inert}`);
    });
    navigation.replace.mockImplementation((target) => {
      events.push(`replace:${target}:${mount.hidden}:${mount.inert}`);
    });
    const release = guardDocumentNavigation(navigation.view, {
      lifetime: "document",
      onBeforeNavigation: () => {
        events.push("fence");
      },
    });
    try {
      const routeSaw: boolean[] = [];
      const router = (event: Event): void => {
        routeSaw.push(event.defaultPrevented);
        event.preventDefault();
      };
      document.addEventListener("click", router);
      try {
        document.getElementById("go")!.click();
        expect(routeSaw).toEqual([true]);
        expect(navigation.assign).toHaveBeenCalledWith(`${window.location.origin}/about`);
        expect(mount.hidden).toBe(true);
        expect(mount.inert).toBe(true);
        expect(mount.style.visibility).toBe("hidden");

        window.history.pushState(null, "", "/state-change");
        window.history.replaceState(null, "", "/replace-change");
        expect(navigation.assign).toHaveBeenCalledWith(`${window.location.origin}/state-change`);
        expect(navigation.replace).toHaveBeenCalledWith(`${window.location.origin}/replace-change`);
        // State-only writes remain with the Router's history implementation.
        window.history.replaceState({ depth: 1 }, "");
        expect(window.history.state).toEqual({ depth: 1 });
        expect(events).toEqual([
          "fence",
          `assign:${window.location.origin}/about:true:true`,
          "fence",
          `assign:${window.location.origin}/state-change:true:true`,
          "fence",
          `replace:${window.location.origin}/replace-change:true:true`,
        ]);
      } finally {
        document.removeEventListener("click", router);
      }
    } finally {
      release();
      window.history.replaceState(null, "", "/");
    }
  });

  it("closes operation admission synchronously, then waits for the active Frames terminal", async () => {
    document.body.innerHTML =
      '<div data-project-application><a id="go" href="/about">about</a></div>';
    const mount = document.querySelector<HTMLElement>("div[data-project-application]")!;
    const navigation = mockNavigationView();
    const events: string[] = [];
    const terminal = deferredPromise<void>();
    navigation.assign.mockImplementation((target) => {
      events.push(`assign:${target}:${mount.hidden}:${mount.inert}`);
    });
    const release = guardDocumentNavigation(navigation.view, {
      lifetime: "document",
      onBeforeNavigation: () => {
        events.push("operations-closed");
        return terminal.promise;
      },
    });
    try {
      const routerSaw: boolean[] = [];
      const router = (event: Event): void => {
        routerSaw.push(event.defaultPrevented);
      };
      document.addEventListener("click", router);
      try {
        document.getElementById("go")!.click();
        // The callback's synchronous prefix has already fenced operations when click dispatch returns.
        expect(events).toEqual(["operations-closed"]);
        expect(routerSaw).toEqual([true]);
        expect(navigation.assign).not.toHaveBeenCalled();
        expect(mount.hidden).toBe(false);

        terminal.resolve(undefined);
        await vi.waitFor(() => expect(navigation.assign).toHaveBeenCalledTimes(1));
        expect(events).toEqual([
          "operations-closed",
          `assign:${window.location.origin}/about:true:true`,
        ]);
      } finally {
        document.removeEventListener("click", router);
      }
    } finally {
      release();
    }
  });

  it("suppresses a pending route assignment when exact Frame recovery takes over", async () => {
    document.body.innerHTML =
      '<div data-project-application><a id="go" href="/about">about</a></div>';
    const navigation = mockNavigationView();
    const drained = deferredPromise<boolean>();
    const release = guardDocumentNavigation(navigation.view, {
      lifetime: "document",
      onBeforeNavigation: () => drained.promise,
    });
    try {
      document.getElementById("go")!.click();
      expect(navigation.assign).not.toHaveBeenCalled();
      drained.resolve(false);
      await Promise.resolve();
      await Promise.resolve();
      expect(navigation.assign).not.toHaveBeenCalled();
      expect(navigation.reload).not.toHaveBeenCalled();
    } finally {
      release();
    }
  });

  it("routes a failed Frames drain to terminal recovery and reloads if recovery fails", async () => {
    document.body.innerHTML =
      '<div data-project-application><a id="go" href="/about">about</a></div>';
    const mount = document.querySelector<HTMLElement>("div[data-project-application]")!;
    const navigation = mockNavigationView();
    const events: string[] = [];
    const terminal = deferredPromise<void>();
    navigation.reload.mockImplementation(() => {
      events.push(`reload:${mount.hidden}:${mount.inert}`);
    });
    const drainFailure = new Error("Frames delivery did not complete");
    const recoveryFailure = new Error("terminal recovery failed");
    const onNavigationFailure = vi.fn((cause: unknown) => {
      events.push(`terminal-recovery:${cause === drainFailure}`);
      return Promise.reject(recoveryFailure);
    });
    const release = guardDocumentNavigation(navigation.view, {
      lifetime: "document",
      onBeforeNavigation: () => {
        events.push("operations-closed");
        return terminal.promise;
      },
      onNavigationFailure,
    });
    try {
      document.getElementById("go")!.click();
      expect(events).toEqual(["operations-closed"]);
      terminal.reject(drainFailure);
      await vi.waitFor(() => expect(navigation.reload).toHaveBeenCalledTimes(1));
      expect(onNavigationFailure).toHaveBeenCalledWith(drainFailure);
      expect(events).toEqual(["operations-closed", "terminal-recovery:true", "reload:true:true"]);
      expect(navigation.assign).not.toHaveBeenCalled();
    } finally {
      release();
    }
  });

  it("reloads after a failed Frames drain when terminal recovery is not wired", async () => {
    document.body.innerHTML =
      '<div data-project-application><a id="go" href="/about">about</a></div>';
    const navigation = mockNavigationView();
    const terminal = deferredPromise<void>();
    const onBeforeNavigation = vi.fn(() => terminal.promise);
    const release = guardDocumentNavigation(navigation.view, {
      lifetime: "document",
      onBeforeNavigation,
    });
    try {
      document.getElementById("go")!.click();
      expect(onBeforeNavigation).toHaveBeenCalledTimes(1);
      expect(navigation.reload).not.toHaveBeenCalled();
      terminal.reject(new Error("Frames delivery did not complete"));
      await vi.waitFor(() => expect(navigation.reload).toHaveBeenCalledTimes(1));
      expect(navigation.assign).not.toHaveBeenCalled();
    } finally {
      release();
    }
  });

  it("leaves streamable links, traversals and Router's own history writes native", () => {
    document.body.innerHTML =
      '<div data-project-application><a id="stream" href="/projects/8">p</a>' +
      '<a id="doc" href="/about">about</a></div>';
    const navigation = mockNavigationView("/projects/7");
    let writing = false;
    const events: string[] = [];
    const guard = guardDocumentNavigation(navigation.view, {
      lifetime: "document",
      onBeforeNavigation: () => {
        events.push("fence");
      },
      onBeforeReload: () => {
        events.push("fence-reload");
      },
      streamed: (target) => target.pathname.startsWith("/projects/"),
      passHistoryWrite: () => writing,
    });
    const routeSaw: boolean[] = [];
    const router = (event: Event): void => {
      routeSaw.push(event.defaultPrevented);
      event.preventDefault();
    };
    document.addEventListener("click", router);
    try {
      document.getElementById("stream")!.click();
      document.getElementById("doc")!.click();
      expect(routeSaw).toEqual([false, true]);
      expect(navigation.assign.mock.calls).toEqual([[`${window.location.origin}/about`]]);

      writing = true;
      window.history.pushState(null, "", "/projects/8");
      writing = false;
      expect(window.location.pathname).toBe("/projects/8");
      expect(navigation.assign).toHaveBeenCalledTimes(1);
      window.history.pushState(null, "", "/projects/9");
      expect(navigation.assign).toHaveBeenLastCalledWith(`${window.location.origin}/projects/9`);

      navigation.setHref("/projects/8");
      window.dispatchEvent(new PopStateEvent("popstate"));
      expect(navigation.reload).not.toHaveBeenCalled();
      navigation.setHref("/about");
      window.dispatchEvent(new PopStateEvent("popstate"));
      expect(navigation.reload).toHaveBeenCalledTimes(1);

      // The coordinator's explicit document path fences like any guarded navigation.
      guard.assign(new URL("/elsewhere", window.location.origin), true);
      expect(navigation.replace).toHaveBeenCalledWith(`${window.location.origin}/elsewhere`);
      guard.reload();
      expect(navigation.reload).toHaveBeenCalledTimes(2);
      expect(events).toEqual(["fence", "fence", "fence-reload", "fence", "fence-reload"]);
    } finally {
      document.removeEventListener("click", router);
      guard();
      window.history.replaceState(null, "", "/");
    }
  });

  it("fences and hides synchronously on a route-changing popstate before Router listeners run", () => {
    document.body.innerHTML = "<div data-project-application><h1>old route</h1></div>";
    const mount = document.querySelector<HTMLElement>("div[data-project-application]")!;
    const navigation = mockNavigationView();
    const events: string[] = [];
    navigation.reload.mockImplementation(() => {
      events.push(`reload:${mount.hidden}:${mount.inert}`);
    });
    const release = guardDocumentNavigation(navigation.view, {
      lifetime: "document",
      onBeforeReload: () => {
        events.push("fence");
      },
    });
    const router = vi.fn(() => {
      events.push(`router:${mount.hidden}:${mount.inert}`);
    });
    window.addEventListener("popstate", router);
    try {
      navigation.setHref(`${window.location.origin}/about`);
      window.dispatchEvent(new PopStateEvent("popstate"));
      expect(events).toEqual(["fence", "reload:true:true"]);
      expect(router).not.toHaveBeenCalled();
      expect(navigation.reload).toHaveBeenCalledTimes(1);
      expect(mount.style.visibility).toBe("hidden");
    } finally {
      window.removeEventListener("popstate", router);
      release();
    }
  });

  it("reloads a persisted back-forward-cache document after synchronously fencing its mount", () => {
    document.body.innerHTML = "<div data-project-application><h1>restored route</h1></div>";
    const mount = document.querySelector<HTMLElement>("div[data-project-application]")!;
    const navigation = mockNavigationView();
    const events: string[] = [];
    navigation.reload.mockImplementation(() => {
      events.push(`reload:${mount.hidden}:${mount.inert}`);
    });
    const release = guardDocumentNavigation(navigation.view, {
      lifetime: "document",
      onBeforeReload: () => {
        events.push("fence");
      },
    });
    try {
      const ordinary = new Event("pageshow") as PageTransitionEvent;
      Object.defineProperty(ordinary, "persisted", { value: false });
      window.dispatchEvent(ordinary);
      expect(navigation.reload).not.toHaveBeenCalled();

      const restored = new Event("pageshow") as PageTransitionEvent;
      Object.defineProperty(restored, "persisted", { value: true });
      window.dispatchEvent(restored);
      expect(events).toEqual(["fence", "reload:true:true"]);
      expect(navigation.reload).toHaveBeenCalledTimes(1);
      expect(mount.hidden).toBe(true);
      expect(mount.inert).toBe(true);
      expect(mount.style.visibility).toBe("hidden");
    } finally {
      release();
    }
  });
});

describe("bootstrap fallback and recovery seams", () => {
  it("codes a not-accepted or incomplete document and removes the server root and link", () => {
    expect(bootstrapNotAcceptedDiagnostic("release-mismatch")).toMatchObject({
      code: "KST_SSR_DOCUMENT_NOT_ACCEPTED",
      fault: "system",
      repairId: "report-system-fault",
      params: { reason: "release-mismatch" },
    });
    expect(bootstrapIncompleteDiagnostic("fragments-unsettled")).toMatchObject({
      code: "KST_SSR_DOCUMENT_NOT_ACCEPTED",
      fault: "system",
      repairId: "report-system-fault",
      params: { reason: "fragments-unsettled" },
    });
    load({});
    const parsed = readProjectBootstrapShell(document);
    discardServerRenderedRoot(parsed);
    expect(document.querySelector("[data-ssr-root]")).toBeNull();
    expect(document.querySelector("link[data-release-stylesheet]")).toBeNull();
    expect(document.querySelector("div[data-project-application]")).not.toBeNull();
  });

  it("reports each failed boundary once, only after it recovered", async () => {
    const release = ownBootstrapShellGrantV1(rawGrant()).release;
    let recoverA!: () => void;
    const reports: string[] = [];
    observeHydrationRecovery(
      {
        attemptId: ATTEMPT_ID,
        release,
        witnessFailedBoundaries: [],
        failedBoundaries: ["t0", "t1"],
        recovered: (boundary) =>
          boundary === "t0"
            ? new Promise<void>((resolve) => {
                recoverA = resolve;
              })
            : Promise.reject(new Error("never recovered")),
      },
      (confirmation) => {
        reports.push(confirmation.boundary);
      },
    );
    await Promise.resolve();
    expect(reports).toEqual([]);
    recoverA();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reports).toEqual(["t0"]);
  });

  it("sends nothing for a fragment that confirms after the recovery window", async () => {
    const release = ownBootstrapShellGrantV1(rawGrant()).release;
    let recover!: () => void;
    const reports: string[] = [];
    observeHydrationRecovery(
      {
        attemptId: ATTEMPT_ID,
        release,
        witnessFailedBoundaries: [],
        failedBoundaries: ["t0"],
        recovered: () =>
          new Promise<void>((resolve) => {
            recover = resolve;
          }),
      },
      (confirmation) => {
        reports.push(confirmation.boundary);
      },
      5,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    recover();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reports).toEqual([]);
  });

  it("posts one report under the report's attempt and reads a 409 as a final refusal", async () => {
    const sent: { attempt: string | null; body: unknown }[] = [];
    let answer: Response = new Response("", { status: 500 });
    const transport = createProjectBrowserTransport({
      bootstrap: ownProjectBrowserBootstrapV1(bootstrap("none")),
      fetch: async (input, init) => {
        expect(new URL(String(input as string | URL)).pathname).toBe(
          PROJECT_BOOTSTRAP_RECOVERY_PATH,
        );
        sent.push({
          attempt: new Headers(init?.headers).get(PROJECT_BOOTSTRAP_ATTEMPT_HEADER),
          body: JSON.parse(init?.body as string),
        });
        return answer;
      },
    });
    const report = {
      revision: 1 as const,
      kind: "bootstrap-recovery" as const,
      attemptId: ATTEMPT_ID,
      boundary: "t7041001",
      outcome: "recovered" as const,
    };
    answer = new Response(JSON.stringify({ ...report, kind: "bootstrap-recovery-recorded" }), {
      headers: { "content-type": "application/json" },
    });
    await expect(transport.postRecoveryReport!(report)).resolves.toEqual({ kind: "recorded" });
    const refusal = {
      revision: 1,
      kind: "bootstrap-refused",
      diagnostic: {
        code: "KST_BOOTSTRAP_RECOVERY_REPORT_REFUSED",
        fault: "system",
        repairId: "report-system-fault",
        params: { reason: "window-closed" },
      },
    };
    answer = new Response(JSON.stringify(refusal), {
      status: 409,
      headers: { "content-type": "application/json" },
    });
    await expect(transport.postRecoveryReport!(report)).resolves.toEqual({
      kind: "refused",
      diagnostic: refusal.diagnostic,
    });
    expect(sent).toEqual([
      { attempt: ATTEMPT_ID, body: report },
      { attempt: ATTEMPT_ID, body: report },
    ]);
    // The document transport never had an attempt: the explicit report attempt does not create one.
    expect(transport.attemptId).toBeUndefined();
  });
});

describe("bootstrap attempt echo", () => {
  const CURSOR = Object.freeze({ epoch: "e1", seq: 3 });
  const releaseHeaders = {
    [PROJECT_BROWSER_PROJECT_HEADER]: RELEASE.projectId,
    [PROJECT_BROWSER_VERSION_HEADER]: RELEASE.versionId,
    [PROJECT_BROWSER_PUBLICATION_HEADER]: RELEASE.publicationRef,
    [PROJECT_BROWSER_REVISION_HEADER]: RELEASE.revision.digest,
    [PROJECT_BROWSER_STYLESHEET_HEADER]: RELEASE.stylesheet.digest,
  };
  const refused = {
    revision: 1,
    kind: "bootstrap-refused",
    diagnostic: {
      code: "KST_BOOTSTRAP_EXCHANGE_REFUSED",
      fault: "system",
      repairId: "reload-current-release",
      params: { reason: "expired" },
    },
  };

  function harness(answer: (path: string) => Response) {
    const sent: { path: string; attempt: string | null }[] = [];
    const refusals: unknown[] = [];
    const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input as string | URL)).pathname;
      sent.push({
        path,
        attempt: new Headers(init?.headers).get(PROJECT_BOOTSTRAP_ATTEMPT_HEADER),
      });
      return answer(path);
    };
    const transport = createProjectBrowserTransport({
      bootstrap: ownProjectBrowserBootstrapV1(bootstrap("none")),
      fetch,
      streamFetch: fetch,
      attempt: {
        attemptId: ATTEMPT_ID,
        onRefused: (diagnostic) => {
          refusals.push(diagnostic);
        },
      },
    });
    return { transport, sent, refusals };
  }
  const installedRequest = {
    revision: 1 as const,
    kind: "installed" as const,
    cursor: CURSOR,
    projectId: RELEASE.projectId,
    versionId: RELEASE.versionId,
  };

  it("echoes the attempt on attempt-scoped exchanges until the release is installed-eligible", async () => {
    const { transport, sent } = harness((path) =>
      path === PROJECT_BROWSER_PATHS_V1.clientState
        ? new Response(JSON.stringify({ ...installedRequest, kind: "installed-eligible" }), {
            headers: { "content-type": "application/json", ...releaseHeaders },
          })
        : new Response(null, { status: 204, headers: releaseHeaders }),
    );
    await transport.postDiagnostic!(RELEASE, {
      code: "KST_SSR_DOCUMENT_NOT_ACCEPTED",
      fault: "system",
      repairId: "report-system-fault",
      message: "m",
      params: { reason: "witness-missing" },
    });
    await transport.openEvents(undefined, new AbortController().signal);
    expect(transport.attemptId).toBe(ATTEMPT_ID);
    await transport.postClientState(installedRequest, RELEASE);
    expect(transport.attemptId).toBeUndefined();
    await transport.postDiagnostic!(RELEASE, {
      code: "KST_SSR_DOCUMENT_NOT_ACCEPTED",
      fault: "system",
      repairId: "report-system-fault",
      message: "m",
      params: { reason: "witness-missing" },
    });
    expect(sent.map((row) => [row.path, row.attempt])).toEqual([
      [PROJECT_BROWSER_DIAGNOSTIC_PATH, ATTEMPT_ID],
      [PROJECT_BROWSER_PATHS_V1.events, null],
      [PROJECT_BROWSER_PATHS_V1.clientState, ATTEMPT_ID],
      [PROJECT_BROWSER_DIAGNOSTIC_PATH, null],
    ]);
  });

  it("ends the attempt and reports once on a coded 410; an uncoded 410 is not a refusal", async () => {
    let coded = false;
    const { transport, refusals } = harness(() =>
      coded
        ? new Response(JSON.stringify(refused), {
            status: 410,
            headers: { "content-type": "application/json" },
          })
        : new Response("gone", { status: 410 }),
    );
    const post = () =>
      transport.postDiagnostic!(RELEASE, {
        code: "KST_SSR_DOCUMENT_NOT_ACCEPTED",
        fault: "system",
        repairId: "report-system-fault",
        message: "m",
        params: { reason: "witness-missing" },
      }).catch(() => undefined);
    await post();
    expect(refusals).toEqual([]);
    expect(transport.attemptId).toBe(ATTEMPT_ID);
    coded = true;
    await post();
    await post();
    expect(refusals).toEqual([refused.diagnostic]);
    expect(transport.attemptId).toBeUndefined();
  });

  it("sends an attempt's query attachment without waiting for a read on the wire", async () => {
    vi.useFakeTimers();
    try {
      const { transport, sent } = harness(() => new Response(new ReadableStream()));
      const query = transport.queryFor(RELEASE);
      query.beginRead();
      query.open({ binding: "hydrated-binding" }, { publish: vi.fn() });
      // Installation reports next, and the attempt's transfer needs this attachment sent first.
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toContainEqual({ path: "/_server/query-refresh", attempt: ATTEMPT_ID });
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a reload-target grant that names another cursor or release", async () => {
    const grant = (cursor: { epoch: string; seq: number }, versionId: string) =>
      new Response(
        JSON.stringify({
          revision: 1,
          kind: "reload-target-reserved",
          reloadTargetId: `pba1_${HEX32("6")}`,
          cursor,
          release: { ...RELEASE, versionId },
        }),
        { headers: { "content-type": "application/json", ...releaseHeaders } },
      );
    const request = {
      revision: 1 as const,
      kind: "reload-target" as const,
      cursor: CURSOR,
      versionId: RELEASE.versionId,
    };
    await expect(
      harness(() => grant(CURSOR, RELEASE.versionId)).transport.reserveReloadTarget!(request),
    ).resolves.toMatchObject({ reloadTargetId: `pba1_${HEX32("6")}` });
    await expect(
      harness(() => grant({ epoch: "e1", seq: 4 }, RELEASE.versionId)).transport
        .reserveReloadTarget!(request),
    ).rejects.toThrow(/another release/u);
    await expect(
      harness(() => grant(CURSOR, `b3:${HEX32("8")}`)).transport.reserveReloadTarget!(request),
    ).rejects.toThrow(/another release/u);
  });

  it("rejects a refused reload target with the host's reason", async () => {
    const refused = (reason: string) =>
      new Response(
        JSON.stringify({
          revision: 1,
          kind: "bootstrap-refused",
          diagnostic: {
            code: "KST_RELOAD_TARGET_UNAVAILABLE",
            fault: "system",
            repairId: "reload-current-release",
            params: { reason },
          },
        }),
        { status: 409, headers: { "content-type": "application/json" } },
      );
    const request = {
      revision: 1 as const,
      kind: "reload-target" as const,
      cursor: CURSOR,
      versionId: RELEASE.versionId,
    };
    const error = await harness(() => refused("selection-moved")).transport.reserveReloadTarget!(
      request,
    ).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(ProjectUiRecoveryUnavailableErrorV1);
    expect(error).toMatchObject({ reason: "selection-moved" });
  });
});

describe("issued installation handoff", () => {
  const CURSOR = Object.freeze({ epoch: "e1", seq: 3 });
  function client(prepare: () => Promise<PreparedProjectRelease>, gate?: ProjectBootstrapGate) {
    const log: string[] = [];
    const fence = { fenced: true };
    let snapshots = 0;
    const transport = {
      async settleAttemptAttachments() {
        log.push("attachments-settled");
      },
      async postClientState(request: { kind: string }) {
        log.push(`client-state:${request.kind}`);
        return {
          revision: 1,
          kind: "installed-eligible",
          cursor: CURSOR,
          projectId: RELEASE.projectId,
          versionId: RELEASE.versionId,
        };
      },
      async requestSnapshot() {
        snapshots += 1;
        return { revision: 1, kind: "snapshot", cursor: { epoch: "e1", seq: 9 }, release: RELEASE };
      },
      endAttempt() {
        log.push("end-attempt");
      },
    } as unknown as ProjectBrowserTransport;
    const browser = createProjectBrowserClient({
      transport,
      installer: {} as never,
      fence: {
        setFenced(fenced) {
          fence.fenced = fenced;
        },
      },
      bounds: {
        sseMaxEventBytes: 1_024,
        sseMaxFieldBytes: 1_024,
        immutableCacheEntries: 1,
        immutableCacheBytes: 1_024,
        immutableAssetBytes: 512,
      },
    });
    return {
      browser,
      log,
      fence,
      snapshots: () => snapshots,
      run: () => browser.installIssued(CURSOR, RELEASE, prepare, gate),
    };
  }
  const committed = async () => ({ abort() {}, commit: () => ({ outcome: "committed" as const }) });
  function deferred() {
    let resolve!: (value: boolean) => void;
    return {
      promise: new Promise<boolean>((done) => {
        resolve = done;
      }),
      resolve,
    };
  }

  it("a gated root is interactive while hydrating and confirmed only after the attempt completed", async () => {
    const completion = deferred();
    const { browser, log, fence, run } = client(committed, {
      terminal: Promise.resolve(true),
      completion: completion.promise,
    });
    const outcome = run();
    await vi.waitFor(() => expect(browser.phase).toBe("hydrating"));
    expect(fence.fenced).toBe(false);
    expect(log).toEqual([]);
    completion.resolve(true);
    await expect(outcome).resolves.toBe("installed");
    expect(log).toEqual(["attachments-settled", "client-state:installed"]);
    expect(browser.lastEventId).toBe("pbe1.e1.3");
  });

  it("a refused or incomplete attempt blocks: nothing is confirmed, the attempt stays, the root stays live", async () => {
    const { browser, log, fence, run } = client(committed, {
      terminal: Promise.resolve(false),
      completion: Promise.resolve(false),
    });
    await expect(run()).resolves.toBe("blocked");
    expect(browser.phase).toBe("blocked");
    expect(fence.fenced).toBe(false);
    expect(log).toEqual([]);
    expect(browser.lastEventId).toBeUndefined();
  });

  it("a failed hydrated preparation never retries fresh without an accepted terminal", async () => {
    const refused = client(
      async () => {
        throw new Error("prepare failed");
      },
      { terminal: Promise.resolve(false), completion: Promise.resolve(false) },
    );
    await expect(refused.run()).resolves.toBe("held");
    expect(refused.snapshots()).toBe(0);
    const accepted = client(
      async () => {
        throw new Error("prepare failed");
      },
      { terminal: Promise.resolve(true), completion: Promise.resolve(false) },
    );
    await expect(accepted.run()).resolves.toBe("held");
    expect(accepted.snapshots()).toBe(1);
  });

  it("confirms after the attempt's query attachments settled and resumes the feed after the issued cursor", async () => {
    const { browser, log, run } = client(async () => ({
      abort() {},
      commit: () => ({ outcome: "committed" as const }),
    }));
    await expect(run()).resolves.toBe("installed");
    expect(log).toEqual(["attachments-settled", "client-state:installed"]);
    expect(browser.lastEventId).toBe("pbe1.e1.3");
  });

  it("ends the attempt when the issued release did not install", async () => {
    const { browser, log, run } = client(async () => {
      throw new Error("prepare failed");
    });
    await expect(run()).resolves.toBe("held");
    expect(log).toEqual(["client-state:held", "end-attempt"]);
    expect(browser.lastEventId).toBeUndefined();
  });
});

describe("project shell assets with a panel", () => {
  const text = (value: string) => new TextEncoder().encode(value);
  const shell = () =>
    new ProjectShellAssets({
      javascript: text("globalThis.__karstShellBooted=true;"),
      stylesheet: text("[inert]{cursor:progress}"),
      uiStylesheet: text("[data-helm]{display:block}"),
      graphJavascript: text("export class Graph {}"),
      highlighterJavascript: text("export async function highlightCode(){}"),
      sansFontLatin: new Uint8Array([1]),
      sansFontLatinExt: new Uint8Array([2]),
      programRuntimeJavascript: text("export async function mountProgramClient(){}"),
    });
  const panel = Object.freeze({
    entry: `/m/b3-${"1".repeat(32)}.js`,
    base: `/m/b3-${"2".repeat(32)}.js`,
    preloads: Object.freeze([`/m/b3-${"2".repeat(32)}.js`]),
    modules: new Map(),
  });

  // The shell's members keep the assets hashed from their bytes: only a new stylesheet is hashed.
  it("keeps member assets and hashes only a replaced UI stylesheet", () => {
    const base = shell();
    const hashes = vi.spyOn(hashing, "hashCanonicalId");
    let kept: ProjectShellAssets;
    let restyled: ProjectShellAssets;
    try {
      kept = base.withPanel(panel);
      // The shell identity alone.
      expect(hashes).toHaveBeenCalledTimes(1);
      hashes.mockClear();
      restyled = base.withPanel(panel, text("[data-helm]{display:grid}"));
      expect(hashes).toHaveBeenCalledTimes(2);
    } finally {
      hashes.mockRestore();
    }
    expect(kept.manifest).toEqual(base.manifest);
    expect(kept.identity).not.toBe(base.identity);
    expect(kept.panel).toBe(panel);
    const fresh = new ProjectShellAssets(
      {
        javascript: text("globalThis.__karstShellBooted=true;"),
        stylesheet: text("[inert]{cursor:progress}"),
        uiStylesheet: text("[data-helm]{display:grid}"),
        graphJavascript: text("export class Graph {}"),
        highlighterJavascript: text("export async function highlightCode(){}"),
        sansFontLatin: new Uint8Array([1]),
        sansFontLatinExt: new Uint8Array([2]),
        programRuntimeJavascript: text("export async function mountProgramClient(){}"),
      },
      panel,
    );
    expect(restyled.manifest).toEqual(fresh.manifest);
    expect(restyled.identity).toBe(fresh.identity);
    const served = restyled.read(fresh.manifest.uiStylesheet.path)?.bytes;
    expect(served && new TextDecoder().decode(served)).toBe("[data-helm]{display:grid}");
  });
});
