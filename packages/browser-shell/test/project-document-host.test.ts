import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
// @vitest-environment jsdom
/**
 * Normal-document application host. The first case runs document adoption in
 * Chrome; jsdom 29.1.1 has no `adoptedStyleSheets`, so the document host is
 * injected. Production importer is `product-host-activation.ts`.
 */
import { chromium } from "playwright";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  asStyleRevisionId,
  createInvocationTransportPort,
  type StyleRevisionId,
} from "@karst/client-runtime";
import {
  asReleaseImageId,
  certifiedSourceTargetV1,
  currentClientApplicationPlanV1,
  emptyRuntimeSignalPlanV1,
  type ClientRevisionBootDiagnostic,
  type ClientRevisionBootPorts,
  type ExactReloadPreparationId,
  type ReloadScopeId,
} from "@karst/atlas";

import { createBundledProjectReleaseInstaller } from "../src/project-browser-runtime-adapter";
import { createProjectExactReload } from "../src/project-exact-reload";
import {
  ownProjectReleaseCommitResult,
  PROJECT_REFUSAL_NOTICE_ATTRIBUTE,
} from "../src/project-browser-client";
import {
  createMemoryModulePreparationLedger,
  type ModulePreparationLedger,
} from "../src/module-broker";
import type { ProjectBrowserReleaseV1 } from "../src/project-browser-protocol";
import type { ProjectBrowserTransport } from "../src/project-browser-transport";
import { createProgramStyleRegistry, ProgramStyleRefusal } from "../src/program-style-registry";
import { PROGRAM_REQUEST_MAX_BYTES, type ProgramStylesResponseV1 } from "../src/program-protocol";
import { entry, payload, Sheet } from "./program-style-fixtures";

import {
  APP_HOST_ATTRIBUTE,
  APP_MOUNT_ATTRIBUTE,
  activatePreparedProjectDocumentHost,
  adoptProjectDocumentHost,
  beginProjectDocumentStyleActivation,
  beginPreparedProjectDocumentHostActivation,
  projectDocumentHost,
  type AdoptedSheetsHost,
  type PreparedProjectStyle,
  type ProjectDocumentHost,
  type ProjectStyleSheetLike,
} from "../src/project-document-host";

type Exact<A, B> = [A, B] extends [B, A] ? true : false;
const preparedStyleIdentityIsShared: Exact<PreparedProjectStyle["styleId"], StyleRevisionId> = true;
void preparedStyleIdentityIsShared;
const hostStyleIdentityIsShared: Exact<
  ProjectDocumentHost["styleId"],
  StyleRevisionId | undefined
> = true;
void hostStyleIdentityIsShared;

const STYLE_ID_1 = asStyleRevisionId(`b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`);
const STYLE_ID_2 = asStyleRevisionId(`b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`);
const STYLE_ID_42 = asStyleRevisionId(`b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`);

/** Element identity of two adopted-sheet lists; activation restores a snapshot, not the array object. */
function sameSheets(actual: readonly unknown[] | undefined, expected: readonly unknown[]): boolean {
  return (
    actual !== undefined &&
    actual.length === expected.length &&
    actual.every((sheet, index) => sheet === expected[index])
  );
}

function preparedStyle(styleId = STYLE_ID_1): PreparedProjectStyle {
  return { styleId, sheet: { replaceSync: () => {} } };
}

function unavailableInvocation() {
  return createInvocationTransportPort(async () => ({
    ok: false,
    code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
    fault: "system",
    message: "test invocation unavailable",
    repair: { id: "retry-after", params: { phase: "pre-accept" } },
  }));
}

function unavailableQuery() {
  return {
    beginRead: () => () => undefined,
    open: () => ({
      dispose() {
        /* test query transport */
      },
    }),
  };
}

function projectRevisionFixtureBytes(input: {
  readonly projectId: `npr2_b3:${string}`;
  readonly versionId: `b3:${string}`;
  readonly cold: { readonly url: string; readonly hash: `b3:${string}` };
  readonly library: { readonly url: string; readonly hash: `b3:${string}` };
  readonly styleId: `b3:${string}`;
  readonly server: boolean;
  readonly predecessorImageId?: `b3:${string}` | null;
  readonly environmentFollowsInPlace?: true;
}): Uint8Array {
  const predecessorImageId = input.predecessorImageId ?? null;
  const admittedPredecessorImageId =
    predecessorImageId === null ? null : asReleaseImageId(predecessorImageId);
  const deltas =
    predecessorImageId === null
      ? []
      : [{ slot: "src/App.tsx#App", url: input.cold.url, hash: input.cold.hash }];
  const sourceTarget = certifiedSourceTargetV1({
    revision: 1,
    head: {
      sessionId: "session",
      walEpoch: "epoch",
      seq: predecessorImageId === null ? 0 : 1,
      projectId: input.projectId,
    },
    acceptedRevisionId: `apr2_b3:${"d".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    acceptedTransitionId: `apt3_b3:${"e".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    rosterId: `b3:${"f".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    ...(predecessorImageId === null
      ? {}
      : { correspondenceId: `pci1_b3:${"0".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` }),
  });
  const applicationPlan = currentClientApplicationPlanV1({
    revision: 1,
    sourceTarget,
    imageId: asReleaseImageId(input.versionId),
    predecessorImageId: admittedPredecessorImageId,
    bindings: [],
    renames: [],
    disposals: [],
  });
  const signalPlan = emptyRuntimeSignalPlanV1(
    sourceTarget,
    asReleaseImageId(input.versionId),
    admittedPredecessorImageId,
  );
  return new TextEncoder().encode(
    JSON.stringify({
      revision: 9,
      versionId: input.versionId,
      compilerExecutionId: input.versionId,
      projectId: input.projectId,
      entry: "src/App.tsx#App",
      cold: input.cold,
      library: [input.library],
      ecosystemTouched: [],
      ecosystemCoveredSpecifiers: [],
      authoredImportTables: [],
      projectNamespaces: [],
      sourceTarget,
      applicationPlan,
      signalPlan,
      predecessorImageId,
      deltas,
      removed: [],
      ...(input.environmentFollowsInPlace === undefined ? {} : { environmentFollowsInPlace: true }),
      style: { path: "/assets/style.css", styleId: input.styleId },
      sourceOnly: {
        database: false,
        docker: false,
        schema: false,
        server: input.server,
        zero: false,
      },
    }),
  );
}

/** Injected document adopted-sheet host plus a failure switch. */
function adoptedHosts(): {
  resolve: (document: Document) => AdoptedSheetsHost | undefined;
  sheetsFor: (document: Document) => readonly ProjectStyleSheetLike[];
  failNextAssignment: () => void;
} {
  const hosts = new WeakMap<Document, AdoptedSheetsHost>();
  const seeded: ProjectStyleSheetLike[] = [{ replaceSync: () => {} }];
  let failNext = false;
  const make = (): AdoptedSheetsHost => {
    let sheets: readonly ProjectStyleSheetLike[] = [...seeded];
    return {
      get adoptedStyleSheets(): readonly ProjectStyleSheetLike[] {
        return sheets;
      },
      set adoptedStyleSheets(value: readonly ProjectStyleSheetLike[]) {
        if (failNext) {
          failNext = false;
          throw new Error("adopted-sheet assignment refused");
        }
        sheets = value;
      },
    };
  };
  return {
    resolve: (document) => {
      const existing = hosts.get(document);
      if (existing !== undefined) return existing;
      const created = make();
      hosts.set(document, created);
      return created;
    },
    sheetsFor: (document) => hosts.get(document)?.adoptedStyleSheets ?? [],
    failNextAssignment: () => {
      failNext = true;
    },
  };
}

/**
 * A `Document` whose elements refuse one DOM step. `document` is INJECTED into
 * `projectDocumentHost`, so this is the shape a hostile or merely unusual host
 * environment presents — not a contrivance the production path cannot meet.
 */
function refusingDocument(refuse: "attachShadow" | "createElement"): Document {
  return new Proxy(document, {
    get(target, prop, receiver) {
      if (prop !== "createElement") return Reflect.get(target, prop, receiver) as unknown;
      return (tag: string): Element => {
        if (refuse === "createElement") throw new Error("createElement refused");
        const element = target.createElement(tag);
        Object.defineProperty(element, "attachShadow", {
          value: () => {
            throw new Error("attachShadow refused");
          },
        });
        return element;
      };
    },
  }) as Document;
}

let container: Element;

beforeEach(() => {
  document.body.replaceChildren();
  const main = document.createElement("main");
  main.id = "host-root";
  main.textContent = "Karst is starting";
  document.body.append(main);
  container = main;
});

describe("project-document-host — one normal-document application mount", () => {
  it("installs a live Preflight-style universal rule in the normal document", async () => {
    const browser = await chromium.launch({
      channel: "chrome",
      headless: true,
      args: ["--no-sandbox"],
    });
    try {
      const page = await browser.newPage();
      await page.setContent(
        '<main id="chrome" style="color: rgb(0, 128, 0); margin: 7px">Chrome</main>' +
          '<p id="application">Application</p>',
      );
      const observed = await page.evaluate(() => {
        const style = new CSSStyleSheet();
        style.replaceSync("* { color: rgb(255, 0, 0) !important; margin: 0px !important; }");
        document.adoptedStyleSheets = [style];
        const application = document.querySelector("#application");
        if (!(application instanceof HTMLElement)) throw new Error("missing application");
        const chrome = document.querySelector("#chrome");
        if (!(chrome instanceof HTMLElement)) throw new Error("missing chrome");
        return {
          applicationColor: getComputedStyle(application).color,
          applicationMargin: getComputedStyle(application).margin,
          chromeColor: getComputedStyle(chrome).color,
          chromeMargin: getComputedStyle(chrome).margin,
        };
      });
      expect(observed).toEqual({
        applicationColor: "rgb(255, 0, 0)",
        applicationMargin: "0px",
        chromeColor: "rgb(255, 0, 0)",
        chromeMargin: "0px",
      });
    } finally {
      await browser.close();
    }
  }, 30_000);

  it("creates exactly one ordinary marked mount without calling attachShadow", () => {
    const hosts = adoptedHosts();
    const attachShadow = vi.spyOn(Element.prototype, "attachShadow");
    const result = projectDocumentHost({
      document,
      container,
      style: preparedStyle(),
      adoptedSheetsHost: hosts.resolve,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`)).toHaveLength(1);
    expect(result.host.host.parentNode).toBe(container);
    expect(result.host.host).toBe(result.host.mount);
    expect(result.host.host.shadowRoot).toBeNull();
    expect(attachShadow).not.toHaveBeenCalled();
    expect(result.host.replacedExisting).toBe(false);
  });

  it("exposes the runtime mount directly in the normal document", () => {
    const hosts = adoptedHosts();
    const result = projectDocumentHost({
      document,
      container,
      style: preparedStyle(),
      adoptedSheetsHost: hosts.resolve,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { mount } = result.host;
    expect(mount.getRootNode()).toBe(document);
    expect(mount.hasAttribute(APP_MOUNT_ATTRIBUTE)).toBe(true);
    expect(document.querySelector(`[${APP_MOUNT_ATTRIBUTE}]`)).toBe(mount);
    expect(document.body.contains(mount)).toBe(true);
  });

  it("installs the prepared project stylesheet once on the document", () => {
    const hosts = adoptedHosts();
    const style = preparedStyle(STYLE_ID_42);
    const result = projectDocumentHost({
      document,
      container,
      style,
      adoptedSheetsHost: hosts.resolve,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const adopted = hosts.sheetsFor(document);
    expect(adopted).toHaveLength(2);
    expect(adopted[adopted.length - 1]).toBe(style.sheet);
    expect(result.host.styleId).toBe(STYLE_ID_42);
  });

  it("uses the same document root for project, shell chrome, and boot errors", () => {
    const hosts = adoptedHosts();
    const alert = document.createElement("pre");
    alert.setAttribute("role", "alert");
    alert.setAttribute("data-code", "KST_ACTIVATION_TRANSACTION_FAILED");
    container.append(alert);
    const result = projectDocumentHost({
      document,
      container,
      style: preparedStyle(),
      adoptedSheetsHost: hosts.resolve,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(hosts.sheetsFor(document)).toHaveLength(2);
    expect(alert.getRootNode()).toBe(document);
    expect(container.getRootNode()).toBe(document);
    expect(result.host.root).toBe(document);
    expect(result.host.mount.getRootNode()).toBe(document);
    expect(document.body.textContent).toContain("Karst is starting");
  });

  it("creates no host and refuses with a coded KST_STYLE_ACTIVATION_FAILED when nothing can adopt", () => {
    // The default resolver against jsdom's document: no adopted host.
    const result = projectDocumentHost({ document, container, style: preparedStyle() });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostic.code).toBe("KST_STYLE_ACTIVATION_FAILED");
    expect(result.diagnostic.fault).toBe("system");
    expect(result.diagnostic.reason).toBe("cssom-apply-failure");
    // Transactional: a refused install leaves no half-built application host.
    expect(container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`)).toHaveLength(0);
    expect(document.body.textContent).toContain("Karst is starting");
  });

  it("rolls back and refuses when the adopted-sheet assignment throws", () => {
    const hosts = adoptedHosts();
    hosts.failNextAssignment();
    const result = projectDocumentHost({
      document,
      container,
      style: preparedStyle(),
      adoptedSheetsHost: hosts.resolve,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostic.code).toBe("KST_STYLE_ACTIVATION_FAILED");
    expect(container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`)).toHaveLength(0);
  });

  it("creates the host with no adopted sheet when no prepared style is supplied", () => {
    const result = projectDocumentHost({ document, container });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.host.styleId).toBeUndefined();
    expect(result.host.mount.getRootNode()).toBe(document);
  });

  it("replaces an existing application host instead of adding a second one", () => {
    const hosts = adoptedHosts();
    const first = projectDocumentHost({
      document,
      container,
      style: preparedStyle(),
      adoptedSheetsHost: hosts.resolve,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = projectDocumentHost({
      document,
      container,
      style: preparedStyle(STYLE_ID_2),
      adoptedSheetsHost: hosts.resolve,
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.host.replacedExisting).toBe(true);
    expect(container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`)).toHaveLength(1);
    expect(first.host.host.parentNode).toBeNull();
    expect(second.host.host.parentNode).toBe(container);
  });

  it("removes only the application host on dispose, and is inert when repeated", () => {
    const hosts = adoptedHosts();
    const result = projectDocumentHost({
      document,
      container,
      style: preparedStyle(),
      adoptedSheetsHost: hosts.resolve,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    result.host.dispose();
    result.host.dispose();
    expect(container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`)).toHaveLength(0);
    expect(hosts.sheetsFor(result.host.root)).toHaveLength(1);
    expect(document.body.textContent).toContain("Karst is starting");
  });

  it("still removes the host when reading the adopted-sheet set throws during disposal", () => {
    const readFailure = new Error("adopted-sheet disposal read refused");
    let refuseReads = false;
    let sheets: readonly ProjectStyleSheetLike[] = [];
    const adopted: AdoptedSheetsHost = {
      get adoptedStyleSheets(): readonly ProjectStyleSheetLike[] {
        if (refuseReads) throw readFailure;
        return sheets;
      },
      set adoptedStyleSheets(value: readonly ProjectStyleSheetLike[]) {
        sheets = value;
      },
    };
    const result = projectDocumentHost({
      document,
      container,
      style: preparedStyle(),
      adoptedSheetsHost: () => adopted,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const remove = vi.spyOn(result.host.host, "remove");
    refuseReads = true;

    expect(() => result.host.dispose()).toThrow(readFailure);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(container.querySelector(`[${APP_HOST_ATTRIBUTE}]`)).toBeNull();
    expect(sheets).toHaveLength(1);
    refuseReads = false;
    expect(() => result.host.dispose()).not.toThrow();
    expect(remove).toHaveBeenCalledTimes(1);
    expect(sheets).toHaveLength(0);
  });

  it("retries only the host removal left incomplete by a transient disposal refusal", () => {
    const hosts = adoptedHosts();
    const result = projectDocumentHost({
      document,
      container,
      style: preparedStyle(),
      adoptedSheetsHost: hosts.resolve,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const removalFailure = new Error("accepted host removal refused once");
    const removeHost = result.host.host.remove.bind(result.host.host);
    const remove = vi
      .spyOn(result.host.host, "remove")
      .mockImplementationOnce(() => {
        throw removalFailure;
      })
      .mockImplementation(removeHost);

    expect(() => result.host.dispose()).toThrow(removalFailure);
    expect(container.querySelector(`[${APP_HOST_ATTRIBUTE}]`)).toBe(result.host.host);
    expect(hosts.sheetsFor(result.host.root)).toHaveLength(1);

    expect(() => result.host.dispose()).not.toThrow();
    expect(() => result.host.dispose()).not.toThrow();
    expect(remove).toHaveBeenCalledTimes(2);
    expect(container.querySelector(`[${APP_HOST_ATTRIBUTE}]`)).toBeNull();
  });

  it("pins the jsdom fact the injected adopted host exists for", () => {
    // jsdom has no document adoption array, so tests inject only that missing
    // document capability. No project ShadowRoot is constructed as a substitute.
    expect("adoptedStyleSheets" in document).toBe(false);
  });

  // ─── The build-first/swap-last fence ───────────────────────────────────────
  // `document` and `adoptedSheetsHost` are INJECTED, so every DOM call here runs
  // caller-supplied code. These cases hold the two properties that survives a
  // refusal from any of them: the caller gets a coded Result rather than a bare
  // throw, and a container that already held an application host still holds it.

  it("does not call attachShadow even when every created element would refuse it", () => {
    const result = projectDocumentHost({
      document: refusingDocument("attachShadow"),
      container,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.host.host.shadowRoot).toBeNull();
    expect(container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`)).toHaveLength(1);
  });

  it("leaves the PREVIOUS application host in place when the rebuild refuses", () => {
    const hosts = adoptedHosts();
    const first = projectDocumentHost({
      document,
      container,
      style: preparedStyle(),
      adoptedSheetsHost: hosts.resolve,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    // A re-activation that cannot build its replacement must not cost the user
    // the host they already had. Before the fence this removed the old host
    // first, so the container ended up holding NEITHER — a torn pair.
    hosts.failNextAssignment();
    const second = projectDocumentHost({
      document,
      container,
      style: preparedStyle(STYLE_ID_2),
      adoptedSheetsHost: hosts.resolve,
    });
    expect(second.ok).toBe(false);
    const left = container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`);
    expect(left).toHaveLength(1);
    // By identity, not by count: it is the ORIGINAL host still mounted.
    expect(left[0]).toBe(first.host.host);
    expect(first.host.host.parentNode).toBe(container);
    expect(hosts.sheetsFor(document)).toHaveLength(2);
  });

  it("refuses without tearing when createElement itself refuses", () => {
    const first = projectDocumentHost({ document, container });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const second = projectDocumentHost({
      document: refusingDocument("createElement"),
      container,
    });
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.diagnostic.code).toBe("KST_STYLE_ACTIVATION_FAILED");
    expect(container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`)).toHaveLength(1);
    expect(first.host.host.parentNode).toBe(container);
  });

  it("refuses with a coded Result when the injected sheet resolver throws", () => {
    const result = projectDocumentHost({
      document,
      container,
      style: preparedStyle(),
      adoptedSheetsHost: () => {
        throw new Error("resolver refused");
      },
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostic.code).toBe("KST_STYLE_ACTIVATION_FAILED");
    expect(result.diagnostic.message).toContain("resolver refused");
    expect(container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`)).toHaveLength(0);
  });

  it("refuses with a coded Result when reading adoptedStyleSheets throws", () => {
    const result = projectDocumentHost({
      document,
      container,
      style: preparedStyle(),
      adoptedSheetsHost: () =>
        ({
          get adoptedStyleSheets(): readonly ProjectStyleSheetLike[] {
            throw new Error("getter refused");
          },
          set adoptedStyleSheets(_value: readonly ProjectStyleSheetLike[]) {},
        }) as AdoptedSheetsHost,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostic.code).toBe("KST_STYLE_ACTIVATION_FAILED");
    expect(result.diagnostic.message).toContain("getter refused");
    expect(container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`)).toHaveLength(0);
  });

  // Container swap — paths the build-first/swap-last ordering created, which
  // the cases above do not reach: they poison the build, never the container mutation.

  it("replaces only Karst-owned direct hosts and ignores authored marker attributes", () => {
    const container = document.createElement("main");
    document.body.append(container);
    const accepted = projectDocumentHost({ document, container });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    const authoredDirect = document.createElement("section");
    authoredDirect.setAttribute(APP_HOST_ATTRIBUTE, "");
    const authoredNested = document.createElement("div");
    authoredNested.setAttribute(APP_HOST_ATTRIBUTE, "");
    authoredDirect.append(authoredNested);
    container.append(authoredDirect);

    const result = projectDocumentHost({ document, container });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(accepted.host.host.isConnected).toBe(false);
    expect(result.host.host.parentNode).toBe(container);
    expect(authoredDirect.parentNode).toBe(container);
    expect(authoredNested.parentNode).toBe(authoredDirect);
    expect(container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`)).toHaveLength(3);
    expect(result.host.replacedExisting).toBe(true);
  });

  it("refuses coded when appending the new host throws, leaving the previous one", () => {
    const container = document.createElement("main");
    document.body.append(container);
    const first = projectDocumentHost({ document, container });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    Object.defineProperty(container, "append", {
      configurable: true,
      value: () => {
        throw new Error("append refused");
      },
    });
    const second = projectDocumentHost({ document, container });
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.diagnostic.code).toBe("KST_STYLE_ACTIVATION_FAILED");
    expect(second.diagnostic.message).toContain("append refused");
    // The old host never came out, because it comes out only AFTER the new one
    // goes in. This is the whole point of the ordering.
    const left = container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`);
    expect(left).toHaveLength(1);
    expect(left[0]).toBe(first.host.host);
  });

  it("rolls the new host back when removing the previous one throws", () => {
    const container = document.createElement("main");
    document.body.append(container);
    const first = projectDocumentHost({ document, container });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    Object.defineProperty(first.host.host, "remove", {
      configurable: true,
      value: () => {
        throw new Error("remove refused");
      },
    });
    const second = projectDocumentHost({ document, container });
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.diagnostic.message).toContain("remove refused");
    // Rolled back to exactly the original — not two, and never zero.
    const left = container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`);
    expect(left).toHaveLength(1);
    expect(left[0]).toBe(first.host.host);
  });

  it("restores an accepted host whose removal mutates before throwing", () => {
    const container = document.createElement("main");
    document.body.append(container);
    const first = projectDocumentHost({ document, container });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const nativeRemove = first.host.host.remove.bind(first.host.host);
    Object.defineProperty(first.host.host, "remove", {
      configurable: true,
      value: () => {
        nativeRemove();
        throw new Error("remove threw after detaching the accepted host");
      },
    });

    const second = projectDocumentHost({ document, container });

    expect(second.ok).toBe(false);
    const left = container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`);
    expect(left).toHaveLength(1);
    expect(left[0]).toBe(first.host.host);
    expect(first.host.host.parentNode).toBe(container);
  });

  it("refuses rather than degrading when accepted-host restoration fails", () => {
    const container = document.createElement("main");
    document.body.append(container);
    const first = projectDocumentHost({ document, container });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const accepted = first.host.host;
    const nativeRemove = accepted.remove.bind(accepted);
    Object.defineProperty(accepted, "remove", {
      configurable: true,
      value: () => {
        nativeRemove();
        throw new Error("accepted host detached before refusal");
      },
    });
    const nativeInsertBefore = container.insertBefore.bind(container);
    Object.defineProperty(container, "insertBefore", {
      configurable: true,
      value: (node: Node, child: Node | null) => {
        if (node === accepted) {
          throw new Error("accepted host restoration refused");
        }
        return nativeInsertBefore(node, child);
      },
    });

    const replacement = projectDocumentHost({ document, container });

    expect(replacement).toMatchObject({
      ok: false,
      diagnostic: { code: "KST_STYLE_ACTIVATION_FAILED" },
    });
    expect(container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`)).toHaveLength(1);
    expect(container.querySelector(`[${APP_HOST_ATTRIBUTE}]`)).not.toBe(accepted);
  });

  it("rolls back a host whose append mutates before throwing", () => {
    const container = document.createElement("main");
    document.body.append(container);
    const first = projectDocumentHost({ document, container });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const nativeAppend = container.append.bind(container);
    Object.defineProperty(container, "append", {
      configurable: true,
      value: (...nodes: (Node | string)[]) => {
        nativeAppend(...nodes);
        throw new Error("host append mutated before refusal");
      },
    });

    const replacement = projectDocumentHost({ document, container });

    expect(replacement).toMatchObject({
      ok: false,
      diagnostic: { code: "KST_STYLE_ACTIVATION_FAILED" },
    });
    expect(container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`)).toHaveLength(1);
    expect(container.querySelector(`[${APP_HOST_ATTRIBUTE}]`)).toBe(first.host.host);
  });

  it("ignores authored direct markers even when their remove method refuses", () => {
    const container = document.createElement("main");
    document.body.append(container);
    const accepted = document.createElement("div");
    accepted.setAttribute(APP_HOST_ATTRIBUTE, "");
    accepted.setAttribute("data-generation", "accepted");
    const stuckOrphan = document.createElement("div");
    stuckOrphan.setAttribute(APP_HOST_ATTRIBUTE, "");
    stuckOrphan.setAttribute("data-generation", "stuck-orphan");
    Object.defineProperty(stuckOrphan, "remove", {
      configurable: true,
      value: () => {
        throw new Error("later orphan removal refused");
      },
    });
    container.append(accepted, stuckOrphan);

    const replacement = projectDocumentHost({ document, container });

    expect(replacement.ok).toBe(true);
    const survivors = [...container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`)];
    expect(survivors).toContain(accepted);
    expect(survivors).toContain(stuckOrphan);
    expect(survivors).toHaveLength(3);
  });

  it("does not treat multiple authored marker attributes as accepted hosts", () => {
    const container = document.createElement("main");
    document.body.append(container);
    const restoredOrphan = document.createElement("div");
    restoredOrphan.setAttribute(APP_HOST_ATTRIBUTE, "");
    const lostAccepted = document.createElement("div");
    lostAccepted.setAttribute(APP_HOST_ATTRIBUTE, "");
    container.append(restoredOrphan, lostAccepted);
    const nativeRemove = lostAccepted.remove.bind(lostAccepted);
    Object.defineProperty(lostAccepted, "remove", {
      configurable: true,
      value: () => {
        nativeRemove();
        throw new Error("accepted host detached during multi-host sweep");
      },
    });
    const nativeAppend = container.append.bind(container);
    Object.defineProperty(container, "append", {
      configurable: true,
      value: (...nodes: (Node | string)[]) => {
        if (nodes.length === 1 && nodes[0] === lostAccepted) {
          throw new Error("accepted host restoration refused");
        }
        nativeAppend(...nodes);
      },
    });

    const replacement = projectDocumentHost({ document, container });

    expect(replacement).toMatchObject({ ok: true });
    expect(container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`)).toHaveLength(3);
  });

  it("recovers on the NEXT call when a double fault leaves two hosts behind", () => {
    const container = document.createElement("main");
    document.body.append(container);
    const first = projectDocumentHost({ document, container });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    // Both removes refuse: the old host cannot go, and the new one cannot be
    // rolled back either. The container is knowingly left holding two.
    //
    // The new host is poisoned through the INJECTED document rather than
    // `Element.prototype`, deliberately. Overwriting a prototype method here
    // would replace the real one, and restoring it by deleting the override
    // takes the original with it — breaking every later case in this file that
    // calls `remove`. Measured the hard way.
    Object.defineProperty(first.host.host, "remove", {
      configurable: true,
      value: () => {
        throw new Error("remove refused");
      },
    });
    const unremovableDocument = new Proxy(document, {
      get(target, prop, receiver) {
        if (prop !== "createElement") return Reflect.get(target, prop, receiver) as unknown;
        return (tag: string): Element => {
          const element = target.createElement(tag);
          // `configurable: true` is load-bearing: without it the property
          // defaults to non-configurable and the `deleteProperty` below fails
          // SILENTLY, leaving the orphan permanently unremovable and making
          // this case fail for a reason that has nothing to do with the sweep.
          Object.defineProperty(element, "remove", {
            configurable: true,
            value: () => {
              throw new Error("remove refused");
            },
          });
          return element;
        };
      },
    }) as Document;
    const second = projectDocumentHost({ document: unremovableDocument, container });
    expect(second).toMatchObject({
      ok: false,
      diagnostic: { code: "KST_STYLE_ACTIVATION_FAILED" },
    });
    expect(container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`).length).toBeGreaterThanOrEqual(2);

    // THE POINT: the orphan is not permanent. The next successful call sweeps
    // every marked host, so the invariant repairs itself after the coded
    // refusal rather than accepting the damaged aggregate.
    //
    // Clear the poison from BOTH stranded hosts first — the scenario is a
    // transient refusal that later lifts, not an element that can never be
    // removed. An orphan whose `remove` throws forever is unrepairable by
    // construction and would prove nothing about the sweep.
    for (const stranded of container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`)) {
      Reflect.deleteProperty(stranded, "remove");
    }
    const third = projectDocumentHost({ document, container });
    expect(third.ok).toBe(true);
    if (!third.ok) return;
    const after = container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`);
    expect(after).toHaveLength(1);
    expect(after[0]).toBe(third.host.host);
  });

  it("still builds normally through the fence — the accepting control", () => {
    // Guards the cases above against passing because everything refuses.
    const hosts = adoptedHosts();
    const result = projectDocumentHost({
      document,
      container,
      style: preparedStyle(),
      adoptedSheetsHost: hosts.resolve,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`)).toHaveLength(1);
    expect(result.host.mount.getRootNode()).toBe(document);
    expect(hosts.sheetsFor(result.host.root)).toHaveLength(2);
  });

  it("activates a fully prepared off-live host by appending new before removing old", () => {
    const hosts = adoptedHosts();
    const acceptedStyle = preparedStyle(STYLE_ID_1);
    const candidateStyle = preparedStyle(STYLE_ID_2);
    const accepted = projectDocumentHost({
      document,
      container,
      style: acceptedStyle,
      adoptedSheetsHost: hosts.resolve,
    });
    const staging = document.createElement("div");
    const candidate = projectDocumentHost({
      document,
      container: staging,
      style: candidateStyle,
      adoptedSheetsHost: hosts.resolve,
    });
    expect(accepted.ok).toBe(true);
    expect(candidate.ok).toBe(true);
    if (!accepted.ok || !candidate.ok) return;
    expect(hosts.sheetsFor(document)).toEqual([expect.any(Object), acceptedStyle.sheet]);

    const mutations: string[] = [];
    const append = container.append.bind(container);
    Object.defineProperty(container, "append", {
      configurable: true,
      value: (...nodes: (Node | string)[]) => {
        mutations.push("append-candidate");
        append(...nodes);
      },
    });
    const remove = accepted.host.host.remove.bind(accepted.host.host);
    Object.defineProperty(accepted.host.host, "remove", {
      configurable: true,
      value: () => {
        mutations.push("remove-accepted");
        remove();
      },
    });

    const activated = activatePreparedProjectDocumentHost(candidate.host, container);
    expect(activated.ok).toBe(true);
    expect(mutations).toEqual(["append-candidate", "remove-accepted"]);
    expect(container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`)).toHaveLength(1);
    expect(container.querySelector(`[${APP_HOST_ATTRIBUTE}]`)).toBe(candidate.host.host);
    expect(hosts.sheetsFor(document)).toEqual([expect.any(Object), candidateStyle.sheet]);
  });

  it("rolls an open activation back to the exact mount and stylesheet identities", () => {
    const hosts = adoptedHosts();
    const accepted = projectDocumentHost({
      document,
      container,
      style: preparedStyle(STYLE_ID_1),
      adoptedSheetsHost: hosts.resolve,
    });
    const staging = document.createElement("div");
    const candidate = projectDocumentHost({
      document,
      container: staging,
      style: preparedStyle(STYLE_ID_2),
      adoptedSheetsHost: hosts.resolve,
    });
    expect(accepted.ok && candidate.ok).toBe(true);
    if (!accepted.ok || !candidate.ok) return;
    const beforeAccepted = document.createElement("header");
    const afterAccepted = document.createElement("footer");
    container.insertBefore(beforeAccepted, accepted.host.host);
    container.append(afterAccepted);
    const beforeCandidate = document.createElement("aside");
    const afterCandidate = document.createElement("nav");
    staging.insertBefore(beforeCandidate, candidate.host.host);
    staging.append(afterCandidate);
    const predecessorSheets = hosts.sheetsFor(document);

    const begun = beginPreparedProjectDocumentHostActivation(candidate.host, container);
    expect(begun.ok).toBe(true);
    if (!begun.ok) return;
    expect(container.querySelector(`[${APP_HOST_ATTRIBUTE}]`)).toBe(candidate.host.host);

    const restored = begun.activation.rollback();

    expect(restored.ok).toBe(true);
    expect(container.querySelector(`[${APP_HOST_ATTRIBUTE}]`)).toBe(accepted.host.host);
    expect(staging.querySelector(`[${APP_HOST_ATTRIBUTE}]`)).toBe(candidate.host.host);
    expect([...container.children]).toEqual([beforeAccepted, accepted.host.host, afterAccepted]);
    expect([...staging.children]).toEqual([beforeCandidate, candidate.host.host, afterCandidate]);
    expect(sameSheets(hosts.sheetsFor(document), predecessorSheets)).toBe(true);
  });

  it("rolls an in-place style activation back without replacing the live mount", () => {
    const hosts = adoptedHosts();
    const predecessorStyle = preparedStyle(STYLE_ID_1);
    const accepted = projectDocumentHost({
      document,
      container,
      style: predecessorStyle,
      adoptedSheetsHost: hosts.resolve,
    });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    const predecessorMount = accepted.host.mount;
    const predecessorSheets = hosts.sheetsFor(document);

    const begun = beginProjectDocumentStyleActivation(accepted.host, preparedStyle(STYLE_ID_2));
    expect(begun.ok).toBe(true);
    if (!begun.ok) return;
    expect(sameSheets(hosts.sheetsFor(document), predecessorSheets)).toBe(false);

    const restored = begun.activation.rollback();

    expect(restored.ok).toBe(true);
    expect(accepted.host.mount).toBe(predecessorMount);
    expect(accepted.host.styleId).toBe(STYLE_ID_1);
    expect(sameSheets(hosts.sheetsFor(document), predecessorSheets)).toBe(true);
  });

  it("restores the exact sheet array when in-place assignment mutates then throws", () => {
    const predecessorStyle = preparedStyle(STYLE_ID_1);
    const successorStyle = preparedStyle(STYLE_ID_2);
    const unrelated = { replaceSync: () => undefined };
    let sheets: readonly ProjectStyleSheetLike[] = [unrelated];
    let mutateThenThrow = false;
    const adopted: AdoptedSheetsHost = {
      get adoptedStyleSheets() {
        return sheets;
      },
      set adoptedStyleSheets(value) {
        sheets = value;
        if (mutateThenThrow) {
          mutateThenThrow = false;
          throw new Error("assignment mutated then refused");
        }
      },
    };
    const accepted = projectDocumentHost({
      document,
      container,
      style: predecessorStyle,
      adoptedSheetsHost: () => adopted,
    });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    const predecessorSheets = sheets;
    mutateThenThrow = true;

    const begun = beginProjectDocumentStyleActivation(accepted.host, successorStyle);

    expect(begun).toMatchObject({
      ok: false,
      predecessorIntact: true,
      diagnostic: { code: "KST_STYLE_ACTIVATION_FAILED" },
    });
    expect(sameSheets(sheets, predecessorSheets)).toBe(true);
    expect(accepted.host.styleId).toBe(STYLE_ID_1);
  });

  it("reports an unverified predecessor when stylesheet assignment and restoration both refuse", () => {
    const predecessorStyle = preparedStyle(STYLE_ID_1);
    const successorStyle = preparedStyle(STYLE_ID_2);
    let sheets: readonly ProjectStyleSheetLike[] = [];
    let refuseRestore = false;
    let refuseWrites = false;
    const adopted: AdoptedSheetsHost = {
      get adoptedStyleSheets() {
        return sheets;
      },
      set adoptedStyleSheets(value) {
        if (!refuseWrites) {
          sheets = value;
          return;
        }
        if (!refuseRestore) {
          sheets = value;
          refuseRestore = true;
        }
        throw new Error("stylesheet assignment refused");
      },
    };
    const accepted = projectDocumentHost({
      document,
      container,
      style: predecessorStyle,
      adoptedSheetsHost: () => adopted,
    });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    expect(sheets).toContain(predecessorStyle.sheet);
    refuseWrites = true;

    const begun = beginProjectDocumentStyleActivation(accepted.host, successorStyle);

    expect(begun).toMatchObject({
      ok: false,
      predecessorIntact: false,
      diagnostic: {
        code: "KST_STYLE_ACTIVATION_FAILED",
        message: expect.stringContaining("could not be restored"),
      },
    });
    expect(sheets).toContain(successorStyle.sheet);
    expect(() => accepted.host.dispose()).toThrow("stylesheet assignment refused");
    refuseWrites = false;
    accepted.host.dispose();
    expect(sheets).toEqual([]);
  });

  it("removes both owned sheets when an open style activation cannot roll back", () => {
    const predecessorStyle = preparedStyle(STYLE_ID_1);
    const successorStyle = preparedStyle(STYLE_ID_2);
    let sheets: readonly ProjectStyleSheetLike[] = [];
    let refuseRollback = false;
    const adopted: AdoptedSheetsHost = {
      get adoptedStyleSheets() {
        return sheets;
      },
      set adoptedStyleSheets(value) {
        if (refuseRollback) throw new Error("stylesheet rollback refused");
        sheets = value;
      },
    };
    const accepted = projectDocumentHost({
      document,
      container,
      style: predecessorStyle,
      adoptedSheetsHost: () => adopted,
    });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    const begun = beginProjectDocumentStyleActivation(accepted.host, successorStyle);
    expect(begun.ok).toBe(true);
    if (!begun.ok) return;
    expect(sheets).toContain(successorStyle.sheet);

    refuseRollback = true;
    expect(begun.activation.rollback()).toMatchObject({
      ok: false,
      diagnostic: {
        code: "KST_STYLE_ACTIVATION_FAILED",
        message: expect.stringContaining("rolling back"),
      },
    });
    expect(() => accepted.host.dispose()).toThrow("stylesheet rollback refused");
    refuseRollback = false;
    accepted.host.dispose();
    expect(sheets).toEqual([]);
  });

  it("commits an in-place style activation as the live host's owned sheet", () => {
    const hosts = adoptedHosts();
    const predecessorStyle = preparedStyle(STYLE_ID_1);
    const successorStyle = preparedStyle(STYLE_ID_2);
    const accepted = projectDocumentHost({
      document,
      container,
      style: predecessorStyle,
      adoptedSheetsHost: hosts.resolve,
    });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    const predecessorMount = accepted.host.mount;

    const begun = beginProjectDocumentStyleActivation(accepted.host, successorStyle);
    expect(begun.ok).toBe(true);
    if (!begun.ok) return;
    const committed = begun.activation.commit();

    expect(committed.ok).toBe(true);
    expect(accepted.host.mount).toBe(predecessorMount);
    expect(accepted.host.styleId).toBe(STYLE_ID_2);
    expect(hosts.sheetsFor(document)).toContain(successorStyle.sheet);
    expect(hosts.sheetsFor(document)).not.toContain(predecessorStyle.sheet);

    accepted.host.dispose();
    expect(hosts.sheetsFor(document)).not.toContain(successorStyle.sheet);
  });

  it("writes no sheet for a style activation of the installed sheet, committed or rolled back", () => {
    const hosts = adoptedHosts();
    const installed = preparedStyle(STYLE_ID_1);
    const accepted = projectDocumentHost({
      document,
      container,
      style: installed,
      adoptedSheetsHost: hosts.resolve,
    });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    expect(accepted.host.sheet).toBe(installed.sheet);
    const before = hosts.sheetsFor(document);

    // Any write would throw: the same sheet under a later style revision needs none.
    hosts.failNextAssignment();
    const rolledBack = beginProjectDocumentStyleActivation(accepted.host, {
      styleId: STYLE_ID_2,
      sheet: installed.sheet,
    });
    expect(rolledBack.ok).toBe(true);
    if (!rolledBack.ok) return;
    expect(rolledBack.activation.rollback().ok).toBe(true);
    expect(accepted.host.styleId).toBe(STYLE_ID_1);

    const begun = beginProjectDocumentStyleActivation(accepted.host, {
      styleId: STYLE_ID_2,
      sheet: installed.sheet,
    });
    expect(begun.ok).toBe(true);
    if (!begun.ok) return;
    expect(begun.activation.commit().ok).toBe(true);
    // The array object itself: nothing was assigned.
    expect(hosts.sheetsFor(document)).toBe(before);
    expect(accepted.host.styleId).toBe(STYLE_ID_2);
    expect(accepted.host.sheet).toBe(installed.sheet);

    // The refused write is still armed: a changed sheet does write, and refuses.
    const changed = beginProjectDocumentStyleActivation(accepted.host, preparedStyle(STYLE_ID_42));
    expect(changed.ok).toBe(false);
    expect(sameSheets(hosts.sheetsFor(document), before)).toBe(true);
  });

  it("a release begin after a rolled-back preview activation leaves only the release sheet", () => {
    const hosts = adoptedHosts();
    const saved = preparedStyle(STYLE_ID_1);
    const accepted = projectDocumentHost({
      document,
      container,
      style: saved,
      adoptedSheetsHost: hosts.resolve,
    });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    const savedSheets = hosts.sheetsFor(document);
    // A preview's adoption is never committed; the release that replaces it rolls it back first.
    const preview = preparedStyle(STYLE_ID_42);
    const begunPreview = beginProjectDocumentStyleActivation(accepted.host, preview);
    expect(begunPreview.ok).toBe(true);
    if (!begunPreview.ok) return;
    expect(hosts.sheetsFor(document)).toContain(preview.sheet);
    expect(hosts.sheetsFor(document)).not.toContain(saved.sheet);
    expect(begunPreview.activation.rollback().ok).toBe(true);
    expect(sameSheets(hosts.sheetsFor(document), savedSheets)).toBe(true);

    const release = preparedStyle(STYLE_ID_2);
    const begun = beginProjectDocumentStyleActivation(accepted.host, release);
    expect(begun.ok).toBe(true);
    if (!begun.ok) return;
    expect(begun.activation.commit().ok).toBe(true);
    expect(sameSheets(hosts.sheetsFor(document), [savedSheets[0]!, release.sheet])).toBe(true);
    // The rolled-back preview activation stays rolled back.
    expect(begunPreview.activation.rollback().ok).toBe(true);
    expect(sameSheets(hosts.sheetsFor(document), [savedSheets[0]!, release.sheet])).toBe(true);
  });

  it("returns a coded refusal and restores the prepared host off-live when old-host removal fails", () => {
    const accepted = projectDocumentHost({ document, container });
    const staging = document.createElement("div");
    const candidate = projectDocumentHost({ document, container: staging });
    expect(accepted.ok).toBe(true);
    expect(candidate.ok).toBe(true);
    if (!accepted.ok || !candidate.ok) return;
    Object.defineProperty(accepted.host.host, "remove", {
      configurable: true,
      value: () => {
        throw new Error("accepted remove refused");
      },
    });

    const activated = activatePreparedProjectDocumentHost(candidate.host, container);
    expect(activated).toMatchObject({
      ok: false,
      diagnostic: { code: "KST_STYLE_ACTIVATION_FAILED" },
    });
    expect(container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`)).toHaveLength(1);
    expect(container.querySelector(`[${APP_HOST_ATTRIBUTE}]`)).toBe(accepted.host.host);
    expect(staging.querySelector(`[${APP_HOST_ATTRIBUTE}]`)).toBe(candidate.host.host);
  });

  it("restores an accepted activation host whose removal mutates before throwing", () => {
    const accepted = projectDocumentHost({ document, container });
    const staging = document.createElement("div");
    const candidate = projectDocumentHost({ document, container: staging });
    expect(accepted.ok).toBe(true);
    expect(candidate.ok).toBe(true);
    if (!accepted.ok || !candidate.ok) return;
    const nativeRemove = accepted.host.host.remove.bind(accepted.host.host);
    Object.defineProperty(accepted.host.host, "remove", {
      configurable: true,
      value: () => {
        nativeRemove();
        throw new Error("activation remove threw after detaching");
      },
    });

    const activated = activatePreparedProjectDocumentHost(candidate.host, container);

    expect(activated.ok).toBe(false);
    expect(container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`)).toHaveLength(1);
    expect(container.querySelector(`[${APP_HOST_ATTRIBUTE}]`)).toBe(accepted.host.host);
    expect(staging.querySelector(`[${APP_HOST_ATTRIBUTE}]`)).toBe(candidate.host.host);
  });

  it("refuses rather than degrading when activation restoration fails", () => {
    const accepted = projectDocumentHost({ document, container });
    const staging = document.createElement("div");
    document.body.append(staging);
    const candidate = projectDocumentHost({ document, container: staging });
    expect(accepted.ok && candidate.ok).toBe(true);
    if (!accepted.ok || !candidate.ok) return;
    const acceptedHost = accepted.host.host;
    const nativeRemove = acceptedHost.remove.bind(acceptedHost);
    Object.defineProperty(acceptedHost, "remove", {
      configurable: true,
      value: () => {
        nativeRemove();
        throw new Error("accepted activation host detached before refusal");
      },
    });
    const nativeInsertBefore = container.insertBefore.bind(container);
    Object.defineProperty(container, "insertBefore", {
      configurable: true,
      value: (node: Node, child: Node | null) => {
        if (node === acceptedHost) {
          throw new Error("accepted activation restoration refused");
        }
        return nativeInsertBefore(node, child);
      },
    });

    const activated = activatePreparedProjectDocumentHost(candidate.host, container);

    expect(activated).toMatchObject({
      ok: false,
      diagnostic: { code: "KST_STYLE_ACTIVATION_FAILED" },
    });
    expect(container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`)).toHaveLength(1);
    expect(container.querySelector(`[${APP_HOST_ATTRIBUTE}]`)).toBe(candidate.host.host);
  });

  it("returns a mutating activation append to its preparation owner", () => {
    const accepted = projectDocumentHost({ document, container });
    const staging = document.createElement("div");
    document.body.append(staging);
    const candidate = projectDocumentHost({ document, container: staging });
    expect(accepted.ok && candidate.ok).toBe(true);
    if (!accepted.ok || !candidate.ok) return;
    const nativeAppend = container.append.bind(container);
    Object.defineProperty(container, "append", {
      configurable: true,
      value: (...nodes: (Node | string)[]) => {
        nativeAppend(...nodes);
        throw new Error("activation append mutated before refusal");
      },
    });

    const activated = activatePreparedProjectDocumentHost(candidate.host, container);

    expect(activated).toMatchObject({
      ok: false,
      diagnostic: { code: "KST_STYLE_ACTIVATION_FAILED" },
    });
    expect(container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`)).toHaveLength(1);
    expect(container.querySelector(`[${APP_HOST_ATTRIBUTE}]`)).toBe(accepted.host.host);
    expect(staging.querySelector(`[${APP_HOST_ATTRIBUTE}]`)).toBe(candidate.host.host);
  });

  it("returns a coded refusal without moving the prepared host when activation append fails", () => {
    const accepted = projectDocumentHost({ document, container });
    const staging = document.createElement("div");
    const candidate = projectDocumentHost({ document, container: staging });
    expect(accepted.ok).toBe(true);
    expect(candidate.ok).toBe(true);
    if (!accepted.ok || !candidate.ok) return;
    Object.defineProperty(container, "append", {
      configurable: true,
      value: () => {
        throw new Error("activation append refused");
      },
    });

    const activated = activatePreparedProjectDocumentHost(candidate.host, container);

    expect(activated).toMatchObject({
      ok: false,
      diagnostic: {
        code: "KST_STYLE_ACTIVATION_FAILED",
        message: expect.stringContaining("activation append refused"),
      },
    });
    expect(container.querySelectorAll(`[${APP_HOST_ATTRIBUTE}]`)).toHaveLength(1);
    expect(container.querySelector(`[${APP_HOST_ATTRIBUTE}]`)).toBe(accepted.host.host);
    expect(staging.querySelector(`[${APP_HOST_ATTRIBUTE}]`)).toBe(candidate.host.host);
  });
});

describe("project release runtime adapter", () => {
  it("keeps a terminal streamed refusal visible when a later runtime fault reports", async () => {
    const notice = document.createElement("output");
    notice.setAttribute("data-project-diagnostic", "");
    notice.setAttribute(PROJECT_REFUSAL_NOTICE_ATTRIBUTE, "");
    notice.textContent = "KST_SSR_REFUSED_AFTER_SHELL: the streamed document was refused";
    container.after(notice);
    const release: ProjectBrowserReleaseV1 = {
      projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      versionId: `b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      publicationRef: `pp1_b3:${"3".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      revision: {
        path: "/assets/client-revision.json",
        digest: `b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        bytes: 1,
        mediaType: "application/json",
      },
      stylesheet: {
        path: "/assets/style.css",
        digest: `b3:${"5".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        bytes: 1,
        mediaType: "text/css",
      },
    };
    const postDiagnostic = vi.fn(async () => {});
    const installer = createBundledProjectReleaseInstaller({
      document,
      container: container as HTMLElement,
      transport: {
        cachedAssetCount: 0,
        programGateway: () => {
          throw new Error("no program gateway in this test");
        },
        cachedAssetBytes: 0,
        invocationFor: unavailableInvocation,
        queryFor: unavailableQuery,
        openEvents: async () => {
          throw new Error("not selected");
        },
        requestSnapshot: async () => {
          throw new Error("not selected");
        },
        postClientState: async () => {
          throw new Error("not selected");
        },
        readImmutableAsset: async () => {
          throw new Error("later runtime fault");
        },
        postDiagnostic,
      },
    });

    await expect(installer.prepare(release)).rejects.toThrow("later runtime fault");
    expect(notice.textContent).toBe(
      "KST_SSR_REFUSED_AFTER_SHELL: the streamed document was refused",
    );
    await vi.waitFor(() =>
      expect(postDiagnostic).toHaveBeenCalledWith(
        release,
        expect.objectContaining({ code: "KST_CLIENT_REVISION_ADMISSION_REFUSED" }),
      ),
    );
    notice.removeAttribute(PROJECT_REFUSAL_NOTICE_ATTRIBUTE);
    await expect(installer.prepare(release)).rejects.toThrow("later runtime fault");
    expect(notice.textContent).toContain("KST_CLIENT_REVISION_ADMISSION_REFUSED");
  });

  it("installs a cold boot over a contained report, holds on any other, and keeps a fallback's notice", async () => {
    const projectId = `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const versionId = `b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const cold = {
      url: `/m/b3-${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`,
      hash: `b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    } as const;
    const library = {
      url: `/m/b3-${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`,
      hash: `b3:${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    } as const;
    const revisionBytes = projectRevisionFixtureBytes({
      versionId,
      projectId,
      cold,
      library,
      styleId: `b3:${"c".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      server: true,
    });
    const styleBytes = new TextEncoder().encode("main { display: block }");
    const release: ProjectBrowserReleaseV1 = Object.freeze({
      projectId,
      versionId,
      publicationRef: `pp1_b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      revision: Object.freeze({
        path: "/assets/client-revision.json",
        digest: `b3:${"5".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        bytes: revisionBytes.byteLength,
        mediaType: "application/json",
      }),
      stylesheet: Object.freeze({
        path: "/__karst/stylesheet/project.css",
        digest: `b3:${"6".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        bytes: styleBytes.byteLength,
        mediaType: "text/css",
      }),
    });
    const slot = "src/app.tsx#App";
    /** A boundary's report carries `contained`; the unhandled-error hook's does not. */
    const reports = {
      contained: Object.freeze({
        code: "KST_AUTHORED_CODE_FAILED",
        fault: "user" as const,
        message: "KST_AUTHORED_CODE_FAILED: client diagnostic",
        params: Object.freeze({ slot }),
        repairId: "fix-node-body",
        contained: true as const,
      }),
      // A managed read the host could not serve: a system fault, contained like an authored one.
      hostRead: Object.freeze({
        code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
        fault: "system" as const,
        message: "KST_QUERY_PRODUCER_INVARIANT_BROKEN: authoritative query producer invariant",
        params: Object.freeze({
          slot,
          phase: "adapter",
          causeCode: "KST_QUERY_HOST_AUTHORITY_FAILED",
        }),
        repairId: "report-system-fault",
        contained: true as const,
      }),
      // A managed read that got no answer: the server could not be reached.
      unreachable: Object.freeze({
        code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
        fault: "system" as const,
        message: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN: client diagnostic",
        params: Object.freeze({ slot }),
        repairId: "report-system-fault",
        contained: true as const,
      }),
      escaped: Object.freeze({
        code: "KST_UNCAUGHT_REACTIVE_ERROR",
        fault: "user" as const,
        message: "KST_UNCAUGHT_REACTIVE_ERROR: reactive error escaped every authored boundary",
        params: Object.freeze({ slot, url: "u", line: "1", column: "1" }),
        repairId: "fix-node-body",
      }),
    };
    const stops: (readonly [string, Promise<unknown> | undefined])[] = [];
    const boot = (kind: keyof typeof reports, stopInReveal = false) => {
      let healed: ClientRevisionBootPorts["failuresHealed"];
      let stopped: ClientRevisionBootPorts["stopped"];
      let reported: ClientRevisionBootPorts["report"] | undefined;
      const box = document.createElement("div");
      document.body.append(box);
      const installer = createBundledProjectReleaseInstaller({
        document,
        container: box,
        transport: {
          cachedAssetCount: 0,
          programGateway: () => {
            throw new Error("no program gateway in this test");
          },
          cachedAssetBytes: 0,
          invocationFor: unavailableInvocation,
          queryFor: unavailableQuery,
          openEvents: async () => {
            throw new Error("not selected");
          },
          requestSnapshot: async () => {
            throw new Error("not selected");
          },
          postClientState: async () => {
            throw new Error("not selected");
          },
          postDiagnostic: async () => {},
          async readImmutableAsset(_release, selected) {
            return selected.path === release.revision.path
              ? new Uint8Array(revisionBytes)
              : new Uint8Array(styleBytes);
          },
        },
        onApplicationStopped: (fault, posted) => void stops.push([fault, posted]),
        nativeImport: async (url: string) => {
          if (url !== library.url) return Object.freeze({ default: () => undefined });
          const bootClientRevision = Object.assign(async () => ({ carried: new Map() }), {
            async prepareCold(manifest: { imageId: string }, ports: ClientRevisionBootPorts) {
              const mount = ports.mount as HTMLElement;
              healed = ports.failuresHealed;
              stopped = ports.stopped;
              reported = ports.report;
              const prepared = {
                imageId: manifest.imageId,
                reveal() {
                  // Two instances of one slot: the first shows its fallback, the second ran clean.
                  mount.innerHTML = `<span data-component-error="${slot}">This section could not render.</span><p>ok</p>`;
                  ports.report(reports[kind]);
                  if (stopInReveal) ports.stopped?.("system");
                },
                finalize() {
                  // The second instance's clean run cleared the slot's mark.
                  ports.failuresHealed?.("boot");
                  return { carried: new Map(), dispose: () => mount.replaceChildren() };
                },
                rollback() {
                  mount.replaceChildren();
                },
                commit() {
                  prepared.reveal();
                  return prepared.finalize();
                },
              };
              return prepared;
            },
          });
          return Object.freeze({ bootClientRevision });
        },
        createSheet: () => ({
          replaceSync() {},
          async replace() {
            return undefined;
          },
        }),
        adoptedSheetsHost: () => {
          let sheets: readonly ProjectStyleSheetLike[] = [];
          return {
            get adoptedStyleSheets() {
              return sheets;
            },
            set adoptedStyleSheets(value) {
              sheets = value;
            },
          };
        },
      });
      return {
        box,
        installer,
        healed: () => healed,
        stopped: () => stopped,
        report: () => reported!,
      };
    };
    const notice = () => document.querySelector("output[data-project-diagnostic]")?.textContent;

    const contained = boot("contained");
    expect(await (await contained.installer.prepare(release)).commit()).toEqual({
      outcome: "committed",
    });
    // The mounted application's stop goes to the page with its fault and its report's post; the
    // stopped boot refuses in-place updates until another boot mounts.
    expect(contained.installer.applicationStopped?.()).toBe(false);
    contained.stopped()!("user");
    expect(stops).toEqual([["user", expect.any(Promise)]]);
    expect(contained.installer.applicationStopped?.()).toBe(true);
    expect(contained.box.querySelector(`[data-component-error="${slot}"]`)).not.toBeNull();
    // The boot found no failing slot, but a fallback still shows: the notice stays.
    expect(notice()).toMatch(/^KST_AUTHORED_CODE_FAILED:/u);
    contained.box.querySelector("[data-component-error]")!.remove();
    contained.healed()?.("landing");
    expect(notice()).toBeUndefined();
    contained.box.remove();

    const hostRead = boot("hostRead");
    expect(await (await hostRead.installer.prepare(release)).commit()).toEqual({
      outcome: "committed",
    });
    expect(notice()).toMatch(/^KST_QUERY_PRODUCER_INVARIANT_BROKEN:/u);
    hostRead.box.querySelector("[data-component-error]")!.remove();
    // Recovered reads heal a slot-scoped notice, whichever slot's report it shows last.
    hostRead.healed()?.("reads");
    expect(notice()).toBeUndefined();
    hostRead.box.remove();

    const unreachable = boot("unreachable");
    expect(await (await unreachable.installer.prepare(release)).commit()).toEqual({
      outcome: "committed",
    });
    expect(notice()).toMatch(/^KST_SERVER_OPERATION_OUTCOME_UNKNOWN:/u);
    unreachable.box.querySelector("[data-component-error]")!.outerHTML =
      `<span data-read-unavailable="${slot}">Could not load. <button>Retry</button></span>`;
    // Another instance's read still could not load: the notice stays.
    unreachable.healed()?.("reads");
    expect(notice()).toMatch(/^KST_SERVER_OPERATION_OUTCOME_UNKNOWN:/u);
    unreachable.box.querySelector("[data-read-unavailable]")!.remove();
    // An action's report of a component code names no slot: no read's recovery vouches for it.
    unreachable.report()({ ...reports.unreachable, params: Object.freeze({}) });
    unreachable.healed()?.("reads");
    expect(notice()).toMatch(/^KST_SERVER_OPERATION_OUTCOME_UNKNOWN:.*\{\}$/u);
    // Another writer replaces the component failure's text: the reads heal cannot vouch for it.
    unreachable.report()(reports.unreachable);
    const shownNotice = document.querySelector("output[data-project-diagnostic]")!;
    const componentText = shownNotice.textContent;
    shownNotice.textContent = "KST_HYDRATION_FAILED: preview";
    unreachable.healed()?.("reads");
    expect(notice()).toBe("KST_HYDRATION_FAILED: preview");
    shownNotice.textContent = componentText;
    unreachable.healed()?.("reads");
    expect(notice()).toBeUndefined();
    unreachable.box.remove();

    const escaped = boot("escaped");
    expect(await (await escaped.installer.prepare(release)).commit()).toMatchObject({
      outcome: "retained-last-good",
    });
    expect(escaped.box.querySelector("[data-component-error]")).toBeNull();
    expect(notice()).toMatch(/^KST_UNCAUGHT_REACTIVE_ERROR:/u);
    // A stop between the boot's reveal and its commit (no page boot is active yet) is followed
    // once the boot commits.
    const early = boot("contained", true);
    expect(await (await early.installer.prepare(release)).commit()).toEqual({
      outcome: "committed",
    });
    expect(stops.map(([fault]) => fault)).toEqual(["user", "system"]);
    expect(early.installer.applicationStopped?.()).toBe(true);
    early.box.remove();
    stops.length = 1;

    // A retained-last-good boot never became active: its stop is no page's.
    escaped.stopped()!("system");
    expect(stops).toHaveLength(1);
  });

  it("answers a replaced public environment from the mounted release's own runtime, and has nothing to update before one mounts", async () => {
    const projectId = `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const versionId = `b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const cold = {
      url: `/m/b3-${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`,
      hash: `b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    } as const;
    const library = {
      url: `/m/b3-${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`,
      hash: `b3:${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    } as const;
    const successorId = `b3:${"3".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    /** The cold release, or its patch successor; `follows` is the document's fact. */
    const releaseOf = (
      follows: boolean,
      successor = false,
    ): { readonly release: ProjectBrowserReleaseV1; readonly bytes: Uint8Array } => {
      const bytes = projectRevisionFixtureBytes({
        versionId: successor ? successorId : versionId,
        projectId,
        cold,
        library,
        styleId: `b3:${"c".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        server: true,
        ...(successor ? { predecessorImageId: versionId } : {}),
        ...(follows ? { environmentFollowsInPlace: true as const } : {}),
      });
      return {
        bytes,
        release: Object.freeze({
          projectId,
          versionId: successor ? successorId : versionId,
          publicationRef: `pp1_b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
          revision: Object.freeze({
            path: "/assets/client-revision.json",
            digest: `b3:${(successor ? "7" : "5").repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
            bytes: bytes.byteLength,
            mediaType: "application/json",
          }),
          stylesheet: Object.freeze({
            path: "/__karst/stylesheet/project.css",
            digest: `b3:${"6".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
            bytes: styleBytes.byteLength,
            mediaType: "text/css",
          }),
        }),
      };
    };
    const styleBytes = new TextEncoder().encode("main { display: block }");
    /**
     * A page whose served library exports `runtime` beside its boot. `install` prepares and
     * commits a release: a cold boot first, a patch after it.
     */
    const pageWith = (runtime: Readonly<Record<string, unknown>>) => {
      const box = document.createElement("div");
      document.body.append(box);
      let served: Uint8Array = new Uint8Array();
      const installer = createBundledProjectReleaseInstaller({
        document,
        container: box,
        transport: {
          cachedAssetCount: 0,
          programGateway: () => {
            throw new Error("no program gateway in this test");
          },
          cachedAssetBytes: 0,
          invocationFor: unavailableInvocation,
          queryFor: unavailableQuery,
          openEvents: async () => {
            throw new Error("not selected");
          },
          requestSnapshot: async () => {
            throw new Error("not selected");
          },
          postClientState: async () => {
            throw new Error("not selected");
          },
          postDiagnostic: async () => {},
          async readImmutableAsset(_release, selected) {
            return selected.path === "/assets/client-revision.json"
              ? new Uint8Array(served)
              : new Uint8Array(styleBytes);
          },
        },
        nativeImport: async (url: string) => {
          if (url !== library.url) return Object.freeze({ default: () => undefined });
          const bootClientRevision = Object.assign(async () => ({ carried: new Map() }), {
            async prepareCold(manifest: { imageId: string }, ports: ClientRevisionBootPorts) {
              const mount = ports.mount as HTMLElement;
              const prepared = {
                imageId: manifest.imageId,
                reveal() {
                  mount.innerHTML = "<p>ok</p>";
                },
                finalize: () => ({ carried: new Map(), dispose: () => mount.replaceChildren() }),
                rollback() {
                  mount.replaceChildren();
                },
                commit() {
                  prepared.reveal();
                  return prepared.finalize();
                },
              };
              return prepared;
            },
            // A patch that installs whole.
            async preparePatch(manifest: { imageId: string }) {
              return {
                commit: () => ({
                  kind: "installed" as const,
                  imageId: manifest.imageId,
                  landed: [],
                  continuity: {
                    transferred: 0,
                    resets: [],
                    totalResets: 0,
                    truncated: false,
                    contradictions: 0,
                  },
                }),
                abort() {},
              };
            },
          });
          return Object.freeze({ bootClientRevision, ...runtime });
        },
        createSheet: () => ({
          replaceSync() {},
          async replace() {
            return undefined;
          },
        }),
        adoptedSheetsHost: () => {
          let sheets: readonly ProjectStyleSheetLike[] = [];
          return {
            get adoptedStyleSheets() {
              return sheets;
            },
            set adoptedStyleSheets(value) {
              sheets = value;
            },
          };
        },
      });
      return {
        installer,
        async install(follows: boolean, successor = false) {
          const selected = releaseOf(follows, successor);
          served = selected.bytes;
          return (await installer.prepare(selected.release)).commit();
        },
      };
    };
    const answers = [true, false];
    let asked = 0;
    const counted = {
      refreshClientEnvironment: () => {
        asked += 1;
        return true;
      },
    };
    const first = pageWith({
      refreshClientEnvironment: () => {
        asked += 1;
        return answers.shift();
      },
    });
    // No mounted release: no client code holds the replaced object.
    expect(first.installer.refreshEnvironment!()).toBe(true);
    expect(asked).toBe(0);
    expect(await first.install(true)).toEqual({ outcome: "committed" });
    // The runtime followed in place; then it could not, and the caller reloads.
    expect(first.installer.refreshEnvironment!()).toBe(true);
    expect(first.installer.refreshEnvironment!()).toBe(false);
    expect(asked).toBe(2);
    // A runtime without the operation cannot follow.
    const older = pageWith({});
    expect(await older.install(true)).toEqual({ outcome: "committed" });
    expect(older.installer.refreshEnvironment!()).toBe(false);
    // A document that does not say the image follows in place reloads: compiled code may hold
    // an environment value, and the runtime, which re-runs no compiled code, is not asked.
    const unproved = pageWith(counted);
    expect(await unproved.install(false)).toEqual({ outcome: "committed" });
    expect(unproved.installer.refreshEnvironment!()).toBe(false);
    expect(asked).toBe(2);
    // The fact is the installed image's: a patch that installs brings its own. Here the
    // successor's compiled code may hold a value, so the page that followed now reloads.
    const losing = pageWith(counted);
    expect(await losing.install(true)).toEqual({ outcome: "committed" });
    expect(losing.installer.refreshEnvironment!()).toBe(true);
    expect(asked).toBe(3);
    expect(await losing.install(false, true)).toEqual({ outcome: "committed" });
    expect(losing.installer.refreshEnvironment!()).toBe(false);
    expect(asked).toBe(3);
    // And the reverse: the successor is proved, so the page that reloaded now follows.
    expect(await unproved.install(true, true)).toEqual({ outcome: "committed" });
    expect(unproved.installer.refreshEnvironment!()).toBe(true);
    expect(asked).toBe(4);
  });

  it("prepares off-mount and commits a verified program release", async () => {
    container.replaceChildren();
    const projectId = `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const versionId = `b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const cold = {
      url: `/m/b3-${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`,
      hash: `b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    } as const;
    const library = {
      url: `/m/b3-${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`,
      hash: `b3:${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    } as const;
    const projectRevisionBytes = projectRevisionFixtureBytes({
      versionId,
      projectId,
      cold,
      library,
      styleId: `b3:${"c".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      server: true,
    });
    let servedRevisionBytes = projectRevisionBytes;
    const projectStyleBytes = new TextEncoder().encode("main { display: block }");
    const postedDiagnostics: Array<{
      readonly release: ProjectBrowserReleaseV1;
      readonly diagnostic: ClientRevisionBootDiagnostic;
    }> = [];
    const selectedRelease: ProjectBrowserReleaseV1 = Object.freeze({
      projectId,
      versionId,
      publicationRef: `pp1_b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      revision: Object.freeze({
        path: "/assets/client-revision.json",
        digest: `b3:${"5".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        bytes: projectRevisionBytes.byteLength,
        mediaType: "application/json",
      }),
      stylesheet: Object.freeze({
        path: "/__karst/stylesheet/project.css",
        digest: `b3:${"6".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        bytes: projectStyleBytes.byteLength,
        mediaType: "text/css",
      }),
    });
    const transport: ProjectBrowserTransport = {
      cachedAssetCount: 0,
      programGateway: () => {
        throw new Error("no program gateway in this test");
      },
      cachedAssetBytes: 0,
      invocationFor: unavailableInvocation,
      queryFor: unavailableQuery,
      openEvents: async () => {
        throw new Error("not selected");
      },
      requestSnapshot: async () => {
        throw new Error("not selected");
      },
      postClientState: async () => {
        throw new Error("not selected");
      },
      postDiagnostic: async (release, diagnostic) => {
        postedDiagnostics.push({ release, diagnostic });
      },
      async readImmutableAsset(_release, selected) {
        return selected.path === selectedRelease.revision.path
          ? new Uint8Array(servedRevisionBytes)
          : new Uint8Array(projectStyleBytes);
      },
    };
    let adoptedSheets: readonly ProjectStyleSheetLike[] = [];
    let styleWriteFailure: "none" | "recoverable" | "unrecoverable" = "none";
    let styleWriteAttempted = false;
    const adopted: AdoptedSheetsHost = {
      get adoptedStyleSheets() {
        return adoptedSheets;
      },
      set adoptedStyleSheets(value) {
        if (styleWriteFailure === "none") {
          adoptedSheets = value;
          return;
        }
        if (!styleWriteAttempted) adoptedSheets = value;
        styleWriteAttempted = true;
        if (styleWriteFailure === "recoverable" && value !== adoptedSheets) {
          adoptedSheets = value;
          return;
        }
        throw new Error("stylesheet assignment refused");
      },
    };
    const exactLedger = createMemoryModulePreparationLedger();
    let refuseExactHead = false;
    let commitUnknownAfterLanding = false;
    let failClientRollback = false;
    const preparationLedger: ModulePreparationLedger = Object.freeze({
      open: exactLedger.open,
      read: exactLedger.read,
      state: exactLedger.state,
      terminate(preparationId, action) {
        if (commitUnknownAfterLanding && action === "commit") {
          exactLedger.terminate(preparationId, action);
          return Object.freeze({ outcome: "unknown" as const, changed: false });
        }
        if (refuseExactHead && action === "commit") {
          return Object.freeze({ outcome: "unknown" as const, changed: false });
        }
        return exactLedger.terminate(preparationId, action);
      },
    });
    const installer = createBundledProjectReleaseInstaller({
      document,
      container: container as HTMLElement,
      transport,
      nativeImport: async (url: string) => {
        if (url !== library.url) return Object.freeze({ default: () => undefined });
        const boot = Object.assign(async () => ({ carried: new Map() }), {
          async prepareCold(manifest: { imageId: string }, ports: ClientRevisionBootPorts) {
            expect(ports.query).toMatchObject({ open: expect.any(Function) });
            const mount = ports.mount as HTMLElement;
            let portal: HTMLElement | undefined;
            let revealed = false;
            const dispose = () => {
              portal?.remove();
              portal = undefined;
              mount.ownerDocument
                .querySelectorAll("[data-project-portal]")
                .forEach((node) => node.remove());
              mount.replaceChildren();
            };
            const prepared = {
              imageId: manifest.imageId,
              reveal() {
                revealed = true;
                mount.textContent = "Hello World";
                portal = mount.ownerDocument.createElement("div");
                portal.setAttribute("data-project-portal", manifest.imageId);
                portal.textContent = "Dialog content";
                mount.ownerDocument.body.append(portal);
              },
              finalize() {
                return { carried: new Map(), dispose };
              },
              rollback() {
                if (revealed) dispose();
                if (failClientRollback) {
                  const diagnostic = Object.freeze({
                    code: "KST_ACTIVATION_TRANSACTION_FAILED",
                    fault: "system" as const,
                    message: "KST_ACTIVATION_TRANSACTION_FAILED: client rollback owner refused",
                    params: Object.freeze({ phase: "rollback", owner: "client" }),
                    repairId: "report-system-fault",
                  });
                  ports.report(diagnostic);
                  throw Object.assign(new Error(diagnostic.message), diagnostic);
                }
              },
              commit() {
                prepared.reveal();
                return prepared.finalize();
              },
            };
            return prepared;
          },
          async preparePatch(manifest: { imageId: string }, ports: ClientRevisionBootPorts) {
            const policy = ports.patchPolicy?.preparePatch({
              imageId: manifest.imageId,
              exactSuccessor: [
                { url: library.url, hash: library.hash, kind: "library" as const },
                { url: cold.url, hash: cold.hash, kind: "cold-revision" as const },
              ],
              deltas: [{ url: cold.url, hash: cold.hash, kind: "delta" as const }],
            });
            let closed = false;
            const refused = (error: unknown) => ({
              kind: "refused" as const,
              diagnostics: [
                {
                  code: "KST_CLIENT_REVISION_ADMISSION_REFUSED",
                  fault: "system" as const,
                  params: Object.freeze({
                    reason: error instanceof Error ? error.message : "patch-commit-refused",
                  }),
                  repairId: "report-system-fault",
                },
              ],
            });
            const failed = () => ({
              kind: "failed" as const,
              diagnostics: [
                {
                  code: "KST_ACTIVATION_TRANSACTION_FAILED",
                  fault: "system" as const,
                  params: Object.freeze({ phase: "rollback", owner: "client" }),
                  repairId: "report-system-fault",
                },
              ],
              recovery: {
                revision: 1 as const,
                sourceImageId: asReleaseImageId(versionId),
                failedTargetImageId: asReleaseImageId(manifest.imageId),
                outcome: {
                  kind: "halted" as const,
                  reason: "restoration-not-built" as const,
                  haltCode: "KST_ACTIVATION_TRANSACTION_FAILED",
                },
                remaining: { entries: [], totalKnown: 0, totalPossible: 0, truncated: false },
              },
            });
            return {
              commit() {
                if (closed) return refused("patch already closed");
                closed = true;
                if (failClientRollback) {
                  try {
                    policy?.abort();
                  } catch {
                    /* the fixture owns no live body */
                  }
                  return failed();
                }
                try {
                  policy?.commit();
                } catch (error) {
                  try {
                    policy?.abort();
                  } catch {
                    /* terminal ledger state is reported below */
                  }
                  return refused(error);
                }
                const previousPortal = document.querySelector("[data-project-portal]");
                previousPortal?.remove();
                const mount = ports.mount as HTMLElement;
                mount.textContent = "Hello World";
                const portal = mount.ownerDocument.createElement("div");
                portal.setAttribute("data-project-portal", manifest.imageId);
                portal.textContent = "Dialog content";
                mount.ownerDocument.body.append(portal);
                return {
                  kind: "installed" as const,
                  imageId: manifest.imageId,
                  landed: ["src/App.tsx#App"],
                  continuity: {
                    transferred: 0,
                    resets: [],
                    totalResets: 0,
                    truncated: false,
                    contradictions: 0,
                  },
                };
              },
              abort() {
                if (closed) return;
                closed = true;
                policy?.abort();
              },
            };
          },
        });
        return Object.freeze({ bootClientRevision: boot });
      },
      createSheet: () => ({
        replaceSync() {
          /* staged CSS lives on the fake adopted sheet */
        },
        async replace() {
          return undefined;
        },
      }),
      adoptedSheetsHost: () => adopted,
      preparationLedger,
    });

    const prepared = await installer.prepare(selectedRelease);
    expect(container.querySelector(`[${APP_HOST_ATTRIBUTE}]`)).toBeNull();
    expect(document.querySelector("[data-project-portal]")).toBeNull();
    expect(await prepared.commit()).toEqual({ outcome: "committed" });
    const host = container.querySelector(`[${APP_HOST_ATTRIBUTE}]`);
    expect(host?.textContent).toContain("Hello World");
    expect(host?.shadowRoot).toBeNull();
    expect(adopted.adoptedStyleSheets).toHaveLength(1);
    const portal = document.querySelector("[data-project-portal]");
    expect(portal?.getRootNode()).toBe(document);
    expect(portal?.textContent).toBe("Dialog content");

    const successorVersionId = `b3:${"3".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    servedRevisionBytes = projectRevisionFixtureBytes({
      versionId: successorVersionId,
      projectId,
      cold,
      library,
      styleId: `b3:${"d".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      server: true,
      predecessorImageId: versionId,
    });
    const successorRelease = Object.freeze({
      ...selectedRelease,
      versionId: successorVersionId,
      revision: Object.freeze({
        ...selectedRelease.revision,
        bytes: servedRevisionBytes.byteLength,
      }),
    });
    // The CSR successor's manifest is admitted once, by the revision decode; the
    // patch preparation receives that value and admits or validates nothing again.
    const spans = new Map<string, number>();
    const workHost = globalThis as { __karstWorkSinkV1?: unknown };
    workHost.__karstWorkSinkV1 = {
      count() {},
      mark() {},
      span(name: string) {
        spans.set(name, (spans.get(name) ?? 0) + 1);
      },
    };
    let successor: Awaited<ReturnType<typeof installer.prepare>>;
    try {
      successor = await installer.prepare(successorRelease);
    } finally {
      delete workHost.__karstWorkSinkV1;
    }
    expect(spans.get("program.admit-patch-manifest")).toBe(1);
    expect(spans.get("program.validate-revision-manifest")).toBeUndefined();
    expect(spans.get("program.normalize-signal-plan")).toBe(1);
    expect(container.querySelector(`[${APP_HOST_ATTRIBUTE}]`)).toBe(host);
    expect(document.querySelector("[data-project-portal]")).toBe(portal);
    refuseExactHead = true;
    expect(await successor.commit()).toEqual({ outcome: "patch-stopped" });
    expect(container.querySelector(`[${APP_HOST_ATTRIBUTE}]`)).toBe(host);
    expect(document.querySelector("[data-project-portal]")).toBe(portal);
    expect(document.querySelector(`[data-project-portal='${successorVersionId}']`)).toBeNull();
    expect(adopted.adoptedStyleSheets).toHaveLength(1);

    failClientRollback = true;
    const rollbackRefusal = await installer.prepare(successorRelease);
    expect(await rollbackRefusal.commit()).toEqual({
      outcome: "patch-stopped",
      recovery: {
        revision: 1,
        sourceImageId: versionId,
        failedTargetImageId: successorVersionId,
        outcome: {
          kind: "halted",
          reason: "restoration-not-built",
          haltCode: "KST_ACTIVATION_TRANSACTION_FAILED",
        },
        remaining: { entries: [], totalKnown: 0, totalPossible: 0, truncated: false },
      },
    });
    expect(postedDiagnostics.at(-1)).toEqual({
      release: successorRelease,
      diagnostic: expect.objectContaining({
        code: "KST_ACTIVATION_TRANSACTION_FAILED",
        fault: "system",
        repairId: "report-system-fault",
        params: {
          phase: "rollback",
          owner: "client",
          recovery: "halted",
          remainingKnown: 0,
          remainingPossible: 0,
        },
      }),
    });
    failClientRollback = false;

    refuseExactHead = false;
    const retriedSuccessor = await installer.prepare(successorRelease);
    expect(await retriedSuccessor.commit()).toEqual({ outcome: "committed" });
    expect(container.querySelector(`[${APP_HOST_ATTRIBUTE}]`)).toBe(host);
    expect(portal?.isConnected).toBe(false);
    expect(document.querySelector(`[data-project-portal='${successorVersionId}']`)).not.toBeNull();
    expect(adopted.adoptedStyleSheets).toHaveLength(1);

    const committedHost = container.querySelector(`[${APP_HOST_ATTRIBUTE}]`);
    const committedPortal = document.querySelector(`[data-project-portal='${successorVersionId}']`);
    commitUnknownAfterLanding = true;
    const uncertain = await installer.prepare(successorRelease);
    expect(await uncertain.commit()).toEqual({
      outcome: "patch-stopped",
    });
    expect(container.querySelector(`[${APP_HOST_ATTRIBUTE}]`)).toBe(committedHost);
    expect(document.querySelector(`[data-project-portal='${successorVersionId}']`)).toBe(
      committedPortal,
    );
    commitUnknownAfterLanding = false;

    // An agent preview's sheet replaces the release's until the release that replaces the preview
    // rolls it back, in its commit, before adopting its own: here the sheet it keeps, since it
    // names the installed stylesheet.
    const releaseSheet = adopted.adoptedStyleSheets[0];
    const previewStyle = installer.previewStyle!;
    const previewSheet = await previewStyle.parse(".tracking-widest{letter-spacing:.1em}");
    expect(
      previewStyle.adopt(`b3:${"e".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`, previewSheet),
    ).toEqual({ ok: true });
    expect(sameSheets(adopted.adoptedStyleSheets, [previewSheet])).toBe(true);
    expect(previewStyle.adopted()).toBe(previewSheet);
    const replacing = await installer.prepare(successorRelease);
    expect(await replacing.commit()).toEqual({ outcome: "committed" });
    expect(sameSheets(adopted.adoptedStyleSheets, [releaseSheet])).toBe(true);
    expect(previewStyle.adopted()).toBeUndefined();
    expect(previewStyle.rollback()).toEqual({ ok: true });
    expect(adopted.adoptedStyleSheets).toHaveLength(1);

    // A preview sheet the release cannot roll back: the release does not commit over it.
    const committedSheets = adopted.adoptedStyleSheets;
    const stuckSheet = await previewStyle.parse(".tracking-wider{letter-spacing:.05em}");
    expect(previewStyle.adopt(`b3:${"f".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`, stuckSheet)).toEqual(
      {
        ok: true,
      },
    );
    styleWriteFailure = "unrecoverable";
    styleWriteAttempted = true;
    const overStuck = await installer.prepare(successorRelease);
    expect(await overStuck.commit()).toEqual({
      outcome: "rollback-failed",
      diagnostic: expect.objectContaining({
        code: "KST_STYLE_ACTIVATION_FAILED",
        message: expect.stringContaining("rolling back the document stylesheet failed"),
      }),
    });
    // The release's own sheet was never adopted.
    expect(sameSheets(adopted.adoptedStyleSheets, [stuckSheet])).toBe(true);
    expect(previewStyle.adopted()).toBeUndefined();
    styleWriteFailure = "none";
    // The fake host's sheets back to the release's, as a restore that had worked would leave them.
    adopted.adoptedStyleSheets = committedSheets;

    // A release with another stylesheet adopts its own sheet, so its commit writes one.
    const restyledRelease = Object.freeze({
      ...successorRelease,
      stylesheet: Object.freeze({
        ...successorRelease.stylesheet,
        digest: `b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
      }),
    });
    const predecessorSheets = adopted.adoptedStyleSheets;
    styleWriteFailure = "recoverable";
    styleWriteAttempted = false;
    const recoverableStyle = await installer.prepare(restyledRelease);
    expect(await recoverableStyle.commit()).toEqual({ outcome: "patch-stopped" });
    expect(sameSheets(adopted.adoptedStyleSheets, predecessorSheets)).toBe(true);

    styleWriteFailure = "unrecoverable";
    styleWriteAttempted = false;
    const unrecoverableStyle = await installer.prepare(restyledRelease);
    expect(await unrecoverableStyle.commit()).toEqual({
      outcome: "rollback-failed",
      diagnostic: expect.objectContaining({
        code: "KST_STYLE_ACTIVATION_FAILED",
        message: expect.stringContaining("could not be restored"),
      }),
    });
    expect(sameSheets(adopted.adoptedStyleSheets, predecessorSheets)).toBe(false);
    styleWriteFailure = "none";

    await installer.discardPoisoned();
    expect(container.querySelector(`[${APP_HOST_ATTRIBUTE}]`)).toBeNull();
    expect(document.querySelector("[data-project-portal]")).toBeNull();
    expect(adopted.adoptedStyleSheets).toEqual([]);
    servedRevisionBytes = projectRevisionBytes;

    let createCount = 0;
    const refusingDocument = new Proxy(document, {
      get(target, property, receiver) {
        if (property !== "createElement") {
          return Reflect.get(target, property, receiver) as unknown;
        }
        return (tagName: string): HTMLElement => {
          createCount += 1;
          if (createCount === 2) throw new Error("prepared project mount refused");
          return target.createElement(tagName);
        };
      },
    }) as Document;
    const preparationRefusal = createBundledProjectReleaseInstaller({
      document: refusingDocument,
      container: container as HTMLElement,
      transport,
      nativeImport: async () => Object.freeze({}),
      createSheet: () => ({
        replaceSync() {
          /* staged CSS lives on the fake adopted sheet */
        },
        async replace() {
          return undefined;
        },
      }),
      adoptedSheetsHost: () => adopted,
    });
    await expect(preparationRefusal.prepare(selectedRelease)).rejects.toMatchObject({
      name: "ProjectReleasePreparationRefusal",
      diagnostic: {
        code: "KST_STYLE_ACTIVATION_FAILED",
        fault: "system",
        reason: "cssom-apply-failure",
        message: expect.stringContaining("prepared project mount refused"),
      },
    });

    const refused = await installer.prepare(selectedRelease);
    Object.defineProperty(container, "append", {
      configurable: true,
      value: () => {
        throw new Error("live project mount refused");
      },
    });
    expect(await refused.commit()).toEqual({
      outcome: "retained-last-good",
      diagnostic: {
        code: "KST_STYLE_ACTIVATION_FAILED",
        fault: "system",
        reason: "cssom-apply-failure",
        message: expect.stringContaining("live project mount refused"),
      },
    });
  });

  it("names a document replacement only on the preparation or the stopped reveal that started it, with its cause", async () => {
    container.replaceChildren();
    const projectId = `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const hex = (digit: string) => `b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const cold = {
      url: `/m/b3-${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`,
      hash: hex("a"),
    } as const;
    const library = {
      url: `/m/b3-${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`,
      hash: hex("b"),
    } as const;
    const newLibrary = {
      url: `/m/b3-${"9".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`,
      hash: hex("9"),
    } as const;
    const releaseOf = (versionId: `b3:${string}`, bytes: Uint8Array): ProjectBrowserReleaseV1 =>
      Object.freeze({
        projectId,
        versionId,
        publicationRef: `pp1_b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        revision: Object.freeze({
          path: "/assets/client-revision.json",
          digest: hex("5"),
          bytes: bytes.byteLength,
          mediaType: "application/json" as const,
        }),
        stylesheet: Object.freeze({
          path: "/__karst/stylesheet/project.css",
          digest: hex("6"),
          bytes: 1,
          mediaType: "text/css" as const,
        }),
      });
    let served = projectRevisionFixtureBytes({
      versionId: hex("2"),
      projectId,
      cold,
      library,
      styleId: hex("c"),
      server: false,
    });
    const transport: ProjectBrowserTransport = {
      cachedAssetCount: 0,
      cachedAssetBytes: 0,
      programGateway: () => {
        throw new Error("no program gateway in this test");
      },
      invocationFor: unavailableInvocation,
      queryFor: unavailableQuery,
      openEvents: async () => {
        throw new Error("not selected");
      },
      requestSnapshot: async () => {
        throw new Error("not selected");
      },
      postClientState: async () => {
        throw new Error("not selected");
      },
      postDiagnostic: async (_release, diagnostic) => {
        posted.push(diagnostic.code);
      },
      readClientData: async () => {
        throw new Error("no NF record in this test");
      },
      async readImmutableAsset(_release, selected) {
        return selected.path === "/assets/client-revision.json"
          ? new Uint8Array(served)
          : new TextEncoder().encode("main{}");
      },
    };
    /** The codes of the diagnostics the page posted. */
    const posted: string[] = [];
    const medium = new Map<string, string>();
    let replaced = 0;
    const exactReload = createProjectExactReload({
      scope: "project-document:test" as ReloadScopeId,
      storage: {
        getItem: (key) => medium.get(key) ?? null,
        setItem: (key, value) => {
          medium.set(key, value);
        },
        removeItem: (key) => {
          medium.delete(key);
        },
      },
      verifyTarget: async () => true,
      replaceDocument: () => {
        replaced += 1;
      },
      preparationId: () => "erp:adapter-test" as ExactReloadPreparationId,
    });
    let replaceNext = false;
    /** The halt code of the next commit's failed reveal, when one fails. */
    let haltNext: string | undefined;
    // The release each preparation serves, with the client image it installs, is the observation
    // basis of the record it installs.
    const interpretedVersions: unknown[] = [];
    const installer = createBundledProjectReleaseInstaller({
      document,
      container: container as HTMLElement,
      transport,
      exactReload,
      nativeImport: async () =>
        Object.freeze({
          bootClientRevision: Object.assign(async () => ({ carried: new Map() }), {
            async prepareCold(manifest: { imageId: string }, ports: ClientRevisionBootPorts) {
              interpretedVersions.push(ports.release);
              const prepared = {
                imageId: manifest.imageId,
                reveal() {},
                rollback() {},
                finalize: () => ({ carried: new Map(), dispose() {} }),
                commit() {
                  return prepared.finalize();
                },
              };
              return prepared;
            },
            async preparePatch(
              manifest: { imageId: string; predecessorImageId: string },
              ports: ClientRevisionBootPorts,
            ) {
              interpretedVersions.push(ports.release);
              if (replaceNext) {
                replaceNext = false;
                const exact = ports.exactReload!;
                const intent = Object.freeze({
                  reloadScopeId: exact.reloadScopeId,
                  predecessorImageId: manifest.predecessorImageId,
                  successorImageId: manifest.imageId,
                });
                const capsule = Object.freeze({
                  projectId: exact.reloadScopeId,
                  predecessorImageId: manifest.predecessorImageId,
                  continuityPolicyId: "client-executor.reload-carry.v2-native",
                  lineage: Object.freeze({
                    installedImageId: manifest.predecessorImageId,
                    failedSuccessorId: null,
                    failedSlots: Object.freeze([]),
                    lastObservedImageId: manifest.predecessorImageId,
                  }),
                });
                const prepared = await exact.prepareExactReload({
                  intent,
                  capsule,
                } as unknown as Parameters<typeof exact.prepareExactReload>[0]);
                if (!prepared.ok) throw new Error("exact reload preparation refused");
                exact.replaceDocument(prepared.preparation);
                medium.clear();
                return {
                  commit: () => ({ kind: "refused" as const, diagnostics: [] }),
                  abort() {},
                };
              }
              const haltCode = haltNext;
              haltNext = undefined;
              if (haltCode !== undefined)
                return {
                  commit: () => ({
                    kind: "failed" as const,
                    diagnostics: [
                      {
                        code: haltCode,
                        fault: "system" as const,
                        params: Object.freeze({ reason: "module-state-written" }),
                        repairId: "readmit-program",
                      },
                    ],
                    recovery: {
                      revision: 1 as const,
                      sourceImageId: asReleaseImageId(manifest.predecessorImageId),
                      failedTargetImageId: asReleaseImageId(manifest.imageId),
                      outcome: {
                        kind: "halted" as const,
                        reason: "restoration-not-built" as const,
                        haltCode,
                      },
                      remaining: { entries: [], totalKnown: 0, totalPossible: 0, truncated: false },
                    },
                  }),
                  abort() {},
                };
              return {
                commit: () => ({
                  kind: "installed" as const,
                  imageId: manifest.imageId,
                  landed: [],
                  continuity: {
                    transferred: 0,
                    resets: [],
                    totalResets: 0,
                    truncated: false,
                    contradictions: 0,
                  },
                }),
                abort() {},
              };
            },
          }),
        }),
      createSheet: () => ({
        replaceSync() {},
        async replace() {
          return undefined;
        },
      }),
      adoptedSheetsHost: () => ({ adoptedStyleSheets: [] }),
    });
    expect(await (await installer.prepare(releaseOf(hex("2"), served))).commit()).toEqual({
      outcome: "committed",
    });
    const successor = (versionId: `b3:${string}`, withLibrary: typeof library) => {
      served = projectRevisionFixtureBytes({
        versionId,
        projectId,
        cold,
        library: withLibrary,
        styleId: hex("d"),
        server: false,
        predecessorImageId: hex("2"),
      });
      return releaseOf(versionId, served);
    };
    replaceNext = true;
    expect((await installer.prepare(successor(hex("3"), newLibrary))).replacingDocument).toEqual({
      reason: "library-changed",
    });
    replaceNext = true;
    expect((await installer.prepare(successor(hex("3"), library))).replacingDocument).toEqual({
      reason: "exact-reload",
    });
    expect(replaced).toBe(2);
    // The document kept running (a cancelled navigation): the next preparation patches in place.
    const inPlace = await installer.prepare(successor(hex("7"), library));
    expect(inPlace.replacingDocument).toBeUndefined();
    // A patch commits in its task and answers there, not by a promise, so the client leaves the
    // document unfenced for it (Client delivery: Fence).
    expect(inPlace.commit()).toEqual({ outcome: "committed" });
    // A reveal the update guard stops (KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE) queues the loader's exact reload: the stop names
    // the replacement, which the client reports as `reloading`: the stop posts no diagnostic.
    // Any other halt leaves the document as it is and posts its diagnostic.
    posted.length = 0;
    haltNext = "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE";
    const guarded = await (await installer.prepare(successor(hex("8"), library))).commit();
    expect(guarded).toMatchObject({
      outcome: "patch-stopped",
      replacingDocument: { reason: "exact-reload" },
    });
    expect(ownProjectReleaseCommitResult(guarded)).toEqual(guarded);
    expect(posted).toEqual([]);
    haltNext = "KST_ACTIVATION_TRANSACTION_FAILED";
    const halted = await (await installer.prepare(successor(hex("8"), library))).commit();
    expect(halted).toMatchObject({ outcome: "patch-stopped" });
    expect(halted).not.toHaveProperty("replacingDocument");
    expect(posted).toEqual(["KST_ACTIVATION_TRANSACTION_FAILED"]);
    // These fixtures' manifests name the release `versionId` as their client image.
    expect(interpretedVersions).toEqual(
      [hex("2"), hex("3"), hex("3"), hex("7"), hex("8"), hex("8")].map((versionId) => ({
        versionId,
        clientImageId: versionId,
      })),
    );
  });

  it("installs an empty final stylesheet artifact in the normal document", async () => {
    container.replaceChildren();
    const projectId = `npr2_b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const versionId = `b3:${"8".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const cold = {
      url: `/m/b3-${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`,
      hash: `b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    } as const;
    const library = {
      url: `/m/b3-${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`,
      hash: `b3:${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    } as const;
    const projectRevisionBytes = projectRevisionFixtureBytes({
      versionId,
      projectId,
      cold,
      library,
      styleId: `b3:${"c".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      server: false,
    });
    const emptyStyleBytes = new Uint8Array();
    let installedCss: string | undefined;
    const selectedRelease: ProjectBrowserReleaseV1 = Object.freeze({
      projectId,
      versionId,
      publicationRef: `pp1_b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      revision: Object.freeze({
        path: "/assets/client-revision.json",
        digest: `b3:${"5".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        bytes: projectRevisionBytes.byteLength,
        mediaType: "application/json",
      }),
      stylesheet: Object.freeze({
        path: "/__karst/stylesheet/project.css",
        digest: `b3:${"6".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        bytes: emptyStyleBytes.byteLength,
        mediaType: "text/css",
      }),
    });
    const adopted: AdoptedSheetsHost = { adoptedStyleSheets: [] };
    const installer = createBundledProjectReleaseInstaller({
      document,
      container: container as HTMLElement,
      transport: {
        cachedAssetCount: 0,
        programGateway: () => {
          throw new Error("no program gateway in this test");
        },
        cachedAssetBytes: 0,
        invocationFor: unavailableInvocation,
        queryFor: unavailableQuery,
        openEvents: async () => {
          throw new Error("not selected");
        },
        requestSnapshot: async () => {
          throw new Error("not selected");
        },
        postClientState: async () => {
          throw new Error("not selected");
        },
        async readImmutableAsset(_release, selected) {
          return selected.path === selectedRelease.revision.path
            ? new Uint8Array(projectRevisionBytes)
            : new Uint8Array(emptyStyleBytes);
        },
      },
      nativeImport: async (url: string) => {
        if (url !== library.url) return Object.freeze({ default: () => undefined });
        const boot = Object.assign(async () => ({ carried: new Map() }), {
          async prepareCold(manifest: { imageId: string }, ports: ClientRevisionBootPorts) {
            const mount = ports.mount as HTMLElement;
            const prepared = {
              imageId: manifest.imageId,
              reveal() {
                mount.textContent = "No authored CSS";
              },
              finalize() {
                return {
                  carried: new Map(),
                  dispose() {
                    mount.replaceChildren();
                  },
                };
              },
              rollback() {
                mount.replaceChildren();
              },
              commit() {
                prepared.reveal();
                return prepared.finalize();
              },
            };
            return prepared;
          },
        });
        return Object.freeze({ bootClientRevision: boot });
      },
      createSheet: () => ({
        replaceSync() {
          /* staged CSS lives on the fake adopted sheet */
        },
        async replace(cssText: string) {
          installedCss = cssText;
          return undefined;
        },
      }),
      adoptedSheetsHost: () => adopted,
    });
    expect(await (await installer.prepare(selectedRelease)).commit()).toEqual({
      outcome: "committed",
    });
    const host = container.querySelector(`[${APP_HOST_ATTRIBUTE}]`);
    expect(host?.textContent).toBe("No authored CSS");
    expect(host?.shadowRoot).toBeNull();
    expect(host?.getRootNode()).toBe(document);
    expect(installedCss).toBe("");
    expect(adopted.adoptedStyleSheets).toHaveLength(1);
  });
});

describe("project release runtime adapter — program style epoch refresh", () => {
  it("never gates the release on program styles: a refusal stops the activations it names; retry-after retries", async () => {
    container.replaceChildren();
    const digest = (fill: string) => `b3:${fill.repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const projectId = `npr2_b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const versionId = digest("8");
    const cold = {
      url: `/m/b3-${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`,
      hash: digest("a"),
    } as const;
    const library = {
      url: `/m/b3-${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`,
      hash: digest("b"),
    } as const;
    const projectRevisionBytes = projectRevisionFixtureBytes({
      versionId,
      projectId,
      cold,
      library,
      styleId: digest("c"),
      server: false,
    });
    const indexes = new Map<string, Uint8Array>();
    const releaseAt = (epochId: string, fill: string): ProjectBrowserReleaseV1 => {
      const bytes = new TextEncoder().encode(
        JSON.stringify({ epochId, utilityInsertionIndex: 0, rules: [] }),
      );
      indexes.set(`/assets/style-index.${fill}.json`, bytes);
      return Object.freeze({
        projectId,
        versionId,
        publicationRef: `pp1_b3:${fill.repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
        revision: {
          path: "/assets/client-revision.json",
          digest: digest("5"),
          bytes: projectRevisionBytes.byteLength,
          mediaType: "application/json" as const,
        },
        stylesheet: {
          path: "/__karst/stylesheet/project.css",
          digest: digest(fill),
          bytes: 1,
          mediaType: "text/css" as const,
        },
        styleIndex: {
          path: `/assets/style-index.${fill}.json`,
          digest: digest(fill),
          bytes: bytes.byteLength,
        },
      });
    };
    const first = releaseAt("epoch-1", "1"),
      themed = releaseAt("epoch-2", "2");
    let answer = (_classes: readonly string[]): ProgramStylesResponseV1 => ({
      ok: false,
      diagnostics: [],
    });
    const asked: [string, readonly string[]][] = [];
    const postDiagnostic = vi.fn(
      async (_release: ProjectBrowserReleaseV1, _diagnostic: ClientRevisionBootDiagnostic) => {},
    );
    const programStyles = createProgramStyleRegistry();
    const sheets: Sheet[] = [];
    /** One page's installer; a second page shares the registry to install `themed` cold. */
    const installerAt = (mount: HTMLElement) =>
      createBundledProjectReleaseInstaller({
        document,
        container: mount,
        programStyles,
        transport: {
          cachedAssetCount: 0,
          cachedAssetBytes: 0,
          programGateway: () =>
            ({
              async styles(epochId: string, classes: readonly string[]) {
                asked.push([epochId, classes]);
                return answer(classes);
              },
            }) as never,
          invocationFor: unavailableInvocation,
          queryFor: unavailableQuery,
          openEvents: async () => {
            throw new Error("not selected");
          },
          requestSnapshot: async () => {
            throw new Error("not selected");
          },
          postClientState: async () => {
            throw new Error("not selected");
          },
          postDiagnostic,
          async readImmutableAsset(_release, selected) {
            if (selected.path === first.revision.path) return new Uint8Array(projectRevisionBytes);
            return indexes.get(selected.path) ?? new Uint8Array();
          },
        },
        nativeImport: async (url: string) => {
          if (url !== library.url) return Object.freeze({ default: () => undefined });
          const boot = Object.assign(async () => ({ carried: new Map() }), {
            async prepareCold(manifest: { imageId: string }, ports: ClientRevisionBootPorts) {
              const target = ports.mount as HTMLElement;
              const prepared = {
                imageId: manifest.imageId,
                reveal() {
                  target.textContent = "styled";
                },
                finalize() {
                  return {
                    carried: new Map(),
                    dispose() {
                      target.replaceChildren();
                    },
                  };
                },
                rollback() {
                  target.replaceChildren();
                },
                commit() {
                  prepared.reveal();
                  return prepared.finalize();
                },
              };
              return prepared;
            },
          });
          return Object.freeze({ bootClientRevision: boot });
        },
        createSheet: () => {
          const sheet = new Sheet();
          sheets.push(sheet);
          return sheet as never;
        },
        adoptedSheetsHost: () => ({ adoptedStyleSheets: [] }),
      });
    const installer = installerAt(container as HTMLElement);
    expect(await (await installer.prepare(first)).commit()).toEqual({ outcome: "committed" });
    const themedStop = vi.fn(),
      plainStop = vi.fn();
    (await programStyles.beginRevision({}, payload([entry("bg-primary")]), themedStop)).commit();
    const plain = {};
    // Enough candidates that one request would exceed the gateway's 32 KiB bound.
    const many = Array.from({ length: 1500 }, (_, n) => `w-[${String(n).padStart(20, "0")}px]`);
    (
      await programStyles.beginRevision(
        plain,
        payload(many.map((name) => entry(name, 2))),
        plainStop,
      )
    ).commit();

    answer = () => ({
      ok: false,
      diagnostics: [
        {
          code: "KST_STYLE_EPOCH_MISMATCH",
          fault: "system",
          message: "The requested style epoch differs from the page release.",
          repair: {
            id: "retry-after",
            params: {
              reason: "style-epoch-mismatch",
              epochId: "epoch-2",
              currentEpochId: "epoch-3",
            },
          },
        },
      ],
    });
    await expect(installer.prepare(themed)).rejects.toBeInstanceOf(ProgramStyleRefusal);
    expect(postDiagnostic).toHaveBeenLastCalledWith(
      themed,
      expect.objectContaining({
        code: "KST_STYLE_EPOCH_MISMATCH",
        repairId: "retry-after",
        params: { reason: "style-epoch-mismatch", epochId: "epoch-2", currentEpochId: "epoch-3" },
      }),
    );
    expect(themedStop).not.toHaveBeenCalled();
    for (const [epochId, classes] of asked) {
      expect(
        new TextEncoder().encode(JSON.stringify({ epochId, classes })).byteLength,
      ).toBeLessThanOrEqual(PROGRAM_REQUEST_MAX_BYTES);
    }
    expect(asked.length).toBeGreaterThan(1);
    expect(asked.flatMap(([, classes]) => classes).sort()).toEqual(["bg-primary", ...many].sort());

    // The project removed its theme import: the server refuses bg-primary (KST_CATALOG_THEME_MISSING), styles the rest.
    asked.length = 0;
    answer = (classes) =>
      classes.includes("bg-primary")
        ? {
            ok: false,
            diagnostics: [
              {
                code: "KST_CATALOG_THEME_MISSING",
                fault: "user",
                message: "bg-primary needs the catalog theme",
                repair: { id: "import-catalog-theme", params: { classes: ["bg-primary"] } },
              },
            ],
          }
        : {
            ok: true,
            styles: { ...payload(classes.map((name) => entry(name, 2))), epochId: "epoch-2" },
          };
    const page = document.createElement("div");
    document.body.append(page);
    try {
      expect(await (await installerAt(page).prepare(themed)).commit()).toEqual({
        outcome: "committed",
      });
    } finally {
      page.remove();
    }
    expect(themedStop).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code: "KST_CATALOG_THEME_MISSING" }),
    );
    expect(plainStop).not.toHaveBeenCalled();
    expect(sheets.at(-1)!.text()).toHaveLength(many.length);
    expect(
      postDiagnostic.mock.calls.some(
        ([, diagnostic]) =>
          diagnostic.code === "KST_CLIENT_REVISION_ADMISSION_REFUSED" ||
          diagnostic.code === "KST_CATALOG_THEME_MISSING",
      ),
    ).toBe(false);
    // The registry stays open for program changes in the committed epoch.
    (
      await programStyles.beginRevision(plain, payload([entry("rotate-12", 2)], "epoch-2"))
    ).commit();
  });
});

describe("project release runtime adapter — a patch that keeps its stylesheet", () => {
  it("keeps the adopted sheet and its program rules for an unchanged stylesheet and style index, and reads a changed one: warm = cold", async () => {
    container.replaceChildren();
    const digest = (fill: string) => `b3:${fill.repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const projectId = `npr2_b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const cold = { url: `/m/b3-${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`, hash: digest("a") };
    const library = {
      url: `/m/b3-${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`,
      hash: digest("b"),
    };
    const css: Record<string, string> = { "1": "main{color:red}", "2": "main{color:blue}" };
    const releaseOf = (version: string, style: string, index: string): ProjectBrowserReleaseV1 =>
      Object.freeze({
        projectId,
        versionId: digest(version),
        publicationRef: `pp1_b3:${version.repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
        revision: {
          path: "/assets/client-revision.json",
          digest: digest(version),
          bytes: 1,
          mediaType: "application/json" as const,
        },
        stylesheet: {
          path: `/__karst/stylesheet/${style}`,
          digest: digest(style),
          bytes: css[style]!.length,
          mediaType: "text/css" as const,
        },
        styleIndex: { path: `/assets/style-index.${index}.json`, digest: digest(index), bytes: 1 },
      });
    // B edits text only; C changes the CSS; D changes the index, to another epoch, under C's CSS.
    const a = releaseOf("2", "1", "1");
    const b = releaseOf("3", "1", "1");
    const c = releaseOf("4", "2", "2");
    const d = releaseOf("9", "2", "3");
    const epochOf = (release: ProjectBrowserReleaseV1) =>
      release.styleIndex!.path.endsWith(".3.json") ? "epoch-2" : "epoch-1";
    /** A fixture sheet that keeps the stylesheet text it was read from. */
    class ReadSheet extends Sheet {
      css = "";
      override async replace(text = ""): Promise<this> {
        this.css = text;
        return this;
      }
    }
    /** One page: `predecessors` names the image each release patches; a release without one boots cold. */
    const pageAt = (mount: HTMLElement, predecessors: ReadonlyMap<string, string>) => {
      const programStyles = createProgramStyleRegistry();
      const reads: string[] = [];
      const asked: string[] = [];
      let sheets: readonly ProjectStyleSheetLike[] = [];
      let writes = 0;
      const adopted: AdoptedSheetsHost = {
        get adoptedStyleSheets() {
          return sheets;
        },
        set adoptedStyleSheets(value) {
          writes += 1;
          sheets = value;
        },
      };
      const landed = (target: HTMLElement, imageId: string) => ({
        commit() {
          target.textContent = imageId;
          return {
            kind: "installed" as const,
            imageId,
            landed: [],
            continuity: {
              transferred: 0,
              resets: [],
              totalResets: 0,
              truncated: false,
              contradictions: 0,
            },
          };
        },
        abort() {},
      });
      const installer = createBundledProjectReleaseInstaller({
        document,
        container: mount,
        programStyles,
        transport: {
          cachedAssetCount: 0,
          cachedAssetBytes: 0,
          // Answers every class asked for, and records the release each request names.
          programGateway: (installed) =>
            ({
              styles: async (epochId: string, classes: readonly string[]) => {
                asked.push(installed()!.versionId);
                return {
                  ok: true,
                  styles: payload(
                    classes.map((name) => entry(name)),
                    epochId,
                  ),
                };
              },
            }) as never,
          invocationFor: unavailableInvocation,
          queryFor: unavailableQuery,
          openEvents: async () => {
            throw new Error("not selected");
          },
          requestSnapshot: async () => {
            throw new Error("not selected");
          },
          postClientState: async () => {
            throw new Error("not selected");
          },
          postDiagnostic: async () => undefined,
          async readImmutableAsset(release, selected) {
            reads.push(selected.path);
            if (selected.path === release.revision.path)
              return projectRevisionFixtureBytes({
                versionId: release.versionId,
                projectId,
                cold,
                library,
                styleId: release.versionId,
                server: false,
                predecessorImageId:
                  (predecessors.get(release.versionId) as `b3:${string}` | undefined) ?? null,
              });
            if (selected.path === release.styleIndex!.path)
              return new TextEncoder().encode(
                JSON.stringify({
                  epochId: epochOf(release),
                  utilityInsertionIndex: 0,
                  rules: [],
                }),
              );
            return new TextEncoder().encode(css[selected.path.split("/").at(-1)!]);
          },
        },
        nativeImport: async (url: string) => {
          if (url !== library.url) return Object.freeze({ default: () => undefined });
          const boot = Object.assign(async () => ({ carried: new Map() }), {
            async prepareCold(manifest: { imageId: string }, ports: ClientRevisionBootPorts) {
              const target = ports.mount as HTMLElement;
              const prepared = {
                imageId: manifest.imageId,
                reveal() {
                  target.textContent = manifest.imageId;
                },
                finalize() {
                  return { carried: new Map(), dispose: () => target.replaceChildren() };
                },
                rollback() {
                  target.replaceChildren();
                },
                commit() {
                  prepared.reveal();
                  return prepared.finalize();
                },
              };
              return prepared;
            },
            async preparePatch(manifest: { imageId: string }, ports: ClientRevisionBootPorts) {
              return landed(ports.mount as HTMLElement, manifest.imageId);
            },
          });
          return Object.freeze({ bootClientRevision: boot });
        },
        createSheet: () => new ReadSheet() as never,
        adoptedSheetsHost: () => adopted,
      });
      return {
        async install(release: ProjectBrowserReleaseV1) {
          reads.length = 0;
          expect(await (await installer.prepare(release)).commit()).toEqual({
            outcome: "committed",
          });
          return [...reads];
        },
        /** A live program mount's class: its rule sits in the adopted sheet. */
        async useProgramClass(epochId = "epoch-1") {
          (await programStyles.beginRevision({}, payload([entry("bg-primary")], epochId))).commit();
        },
        /** A program class no answer carried: the registry asks the gateway, naming a release. */
        async useLateClass(epochId = "epoch-1") {
          asked.length = 0;
          const late = { ...payload([], epochId), candidates: ["late"], classes: ["late"] };
          (await programStyles.beginRevision({}, late)).commit();
          return [...asked];
        },
        sheets: () => sheets,
        writes: () => writes,
        /** What the page shows: its mount, and each adopted sheet's text and program rules. */
        state: () => ({
          mount: mount.textContent,
          epoch: programStyles.adoptedEpochId(),
          sheets: (sheets as unknown as readonly ReadSheet[]).map((sheet) => ({
            css: sheet.css,
            rules: sheet.text(),
          })),
        }),
      };
    };
    /** `release` installed with nothing kept: a fresh page that boots it cold. */
    const coldState = async (release: ProjectBrowserReleaseV1, late = true) => {
      const mount = document.createElement("div");
      document.body.append(mount);
      try {
        const page = pageAt(mount, new Map());
        await page.install(release);
        await page.useProgramClass(epochOf(release));
        if (late) await page.useLateClass(epochOf(release));
        return page.state();
      } finally {
        mount.remove();
      }
    };

    const warm = pageAt(
      container as HTMLElement,
      new Map([
        [b.versionId, a.versionId],
        [c.versionId, b.versionId],
        [d.versionId, c.versionId],
      ]),
    );
    expect(await warm.install(a)).toEqual([a.revision.path, a.stylesheet.path, a.styleIndex!.path]);
    await warm.useProgramClass();
    const sheetA = warm.sheets()[0];
    const writesA = warm.writes();
    expect(warm.state().sheets).toEqual([{ css: css["1"], rules: [entry("bg-primary").css] }]);

    // Hit: the same stylesheet and index. Only the revision is read and no sheet is written.
    expect(await warm.install(b)).toEqual([b.revision.path]);
    expect(warm.sheets()[0]).toBe(sheetA);
    expect(warm.writes()).toBe(writesA);
    expect(warm.state()).toEqual(await coldState(b, false));
    // A class asked for through the kept sheet names the installed release, which the gateway
    // retains, not the release the sheet was read from.
    expect(await warm.useLateClass()).toEqual([b.versionId]);
    expect(warm.state()).toEqual(await coldState(b));

    // Miss: changed CSS. The stylesheet and its index are read and a new sheet replaces the kept one.
    expect(await warm.install(c)).toEqual([c.revision.path, c.stylesheet.path, c.styleIndex!.path]);
    const sheetC = warm.sheets()[0];
    expect(sheetC).not.toBe(sheetA);
    expect(warm.sheets()).toHaveLength(1);
    expect(warm.writes()).toBe(writesA + 1);
    expect(warm.state()).toEqual(await coldState(c));

    // Miss: the same CSS under another index, of another epoch. A new sheet is built from the
    // same bytes and the live program classes are asked for again under the new epoch.
    expect(await warm.install(d)).toEqual([d.revision.path, d.stylesheet.path, d.styleIndex!.path]);
    expect(warm.sheets()[0]).not.toBe(sheetC);
    expect(warm.sheets()).toHaveLength(1);
    expect(warm.state()).toEqual(await coldState(d));
    expect(warm.state()).toEqual({
      mount: d.versionId,
      epoch: "epoch-2",
      sheets: [{ css: css["2"], rules: [entry("bg-primary").css, entry("late").css] }],
    });
  });
});

describe("project release runtime adapter — a styled agent preview", () => {
  it("a page with live program styles adopts a styled preview, and its end restores the program's rules", async () => {
    container.replaceChildren();
    const digest = (fill: string) => `b3:${fill.repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const projectId = `npr2_b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const versionId = digest("8");
    const cold = { url: `/m/b3-${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`, hash: digest("a") };
    const library = {
      url: `/m/b3-${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`,
      hash: digest("b"),
    };
    const revisionBytes = projectRevisionFixtureBytes({
      versionId,
      projectId,
      cold,
      library,
      styleId: digest("c"),
      server: false,
    });
    const indexBytes = new TextEncoder().encode(
      JSON.stringify({ epochId: "epoch-1", utilityInsertionIndex: 0, rules: [] }),
    );
    const release: ProjectBrowserReleaseV1 = Object.freeze({
      projectId,
      versionId,
      publicationRef: `pp1_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
      revision: {
        path: "/assets/client-revision.json",
        digest: digest("5"),
        bytes: revisionBytes.byteLength,
        mediaType: "application/json" as const,
      },
      stylesheet: {
        path: "/__karst/stylesheet/project.css",
        digest: digest("1"),
        bytes: 1,
        mediaType: "text/css" as const,
      },
      styleIndex: { path: "/assets/style-index.1.json", digest: digest("1"), bytes: 1 },
    });
    const programStyles = createProgramStyleRegistry();
    const helm = new Sheet();
    const adopted: AdoptedSheetsHost = { adoptedStyleSheets: [helm as never] };
    const installer = createBundledProjectReleaseInstaller({
      document,
      container: container as HTMLElement,
      programStyles,
      transport: {
        cachedAssetCount: 0,
        cachedAssetBytes: 0,
        programGateway: () => ({ styles: async () => ({ ok: false, diagnostics: [] }) }) as never,
        invocationFor: unavailableInvocation,
        queryFor: unavailableQuery,
        openEvents: async () => {
          throw new Error("not selected");
        },
        requestSnapshot: async () => {
          throw new Error("not selected");
        },
        postClientState: async () => {
          throw new Error("not selected");
        },
        async readImmutableAsset(_release, selected) {
          if (selected.path === release.revision.path) return new Uint8Array(revisionBytes);
          return selected.path === release.styleIndex!.path ? indexBytes : new Uint8Array();
        },
      },
      nativeImport: async (url: string) => {
        if (url !== library.url) return Object.freeze({ default: () => undefined });
        const boot = Object.assign(async () => ({ carried: new Map() }), {
          async prepareCold(manifest: { imageId: string }, ports: ClientRevisionBootPorts) {
            const target = ports.mount as HTMLElement;
            const prepared = {
              imageId: manifest.imageId,
              reveal() {
                target.textContent = "styled";
              },
              finalize() {
                return { carried: new Map(), dispose: () => target.replaceChildren() };
              },
              rollback() {
                target.replaceChildren();
              },
              commit() {
                prepared.reveal();
                return prepared.finalize();
              },
            };
            return prepared;
          },
        });
        return Object.freeze({ bootClientRevision: boot });
      },
      createSheet: () => new Sheet() as never,
      adoptedSheetsHost: () => adopted,
    });
    expect(await (await installer.prepare(release)).commit()).toEqual({ outcome: "committed" });
    // A live program mount's rule sits in the release's sheet.
    (await programStyles.beginRevision({}, payload([entry("bg-primary")]))).commit();
    const releaseSheets = adopted.adoptedStyleSheets;
    const releaseSheet = releaseSheets[1] as unknown as Sheet;
    expect(releaseSheet.text()).toEqual([entry("bg-primary").css]);

    const counted: string[] = [];
    const work = globalThis as { __karstWorkSinkV1?: unknown };
    work.__karstWorkSinkV1 = {
      count: (name: string) => counted.push(name),
      mark() {},
      span() {},
    };
    const port = installer.previewStyle!;
    const candidate = await port.parse(".tracking-widest{letter-spacing:.1em}");
    try {
      // The candidate sheet holds the application's CSS alone; no program-style call is made.
      expect(port.adopt(digest("e"), candidate)).toEqual({ ok: true });
    } finally {
      delete work.__karstWorkSinkV1;
    }
    expect(counted).toContain("client-executor.preview.program-styles-dropped");
    expect(sameSheets(adopted.adoptedStyleSheets, [helm, candidate])).toBe(true);
    expect(port.rollback()).toEqual({ ok: true });
    expect(sameSheets(adopted.adoptedStyleSheets, releaseSheets)).toBe(true);
    expect(releaseSheet.text()).toEqual([entry("bg-primary").css]);
    // The registry was not locked: a program change still applies.
    (await programStyles.beginRevision({}, payload([entry("rotate-12", 2)]))).commit();
    await installer.discardPoisoned();
  });
});

describe("project-document-host — adopting a server-rendered root", () => {
  function serverRoot(): { root: HTMLElement; link: HTMLLinkElement } {
    const root = document.createElement("div");
    root.setAttribute(APP_HOST_ATTRIBUTE, "");
    root.setAttribute(APP_MOUNT_ATTRIBUTE, "");
    root.innerHTML = `<input id="draft" value="server">`;
    container.replaceChildren(root);
    const link = document.createElement("link");
    link.rel = "stylesheet";
    document.head.replaceChildren(link);
    return { root, link };
  }

  it("activates the server root in place and removes the server stylesheet link only at commit", () => {
    const hosts = adoptedHosts();
    const { root, link } = serverRoot();
    const draft = root.querySelector("#draft");
    const style = preparedStyle(STYLE_ID_1);
    const adopted = adoptProjectDocumentHost({
      document,
      container,
      element: root,
      replacesStylesheet: link,
      style,
      adoptedSheetsHost: hosts.resolve,
    });
    expect(adopted.ok).toBe(true);
    if (!adopted.ok) return;
    expect(adopted.host.mount).toBe(root);
    const begun = beginPreparedProjectDocumentHostActivation(adopted.host, container);
    expect(begun.ok).toBe(true);
    if (!begun.ok) return;
    expect([...container.children]).toEqual([root]);
    expect(root.querySelector("#draft")).toBe(draft);
    expect(hosts.sheetsFor(document)).toEqual([expect.any(Object), style.sheet]);
    expect(link.isConnected).toBe(true);
    expect(begun.activation.commit().ok).toBe(true);
    expect(link.isConnected).toBe(false);
    expect([...container.children]).toEqual([root]);
  });

  it("keeps a built host's release stylesheet link through its off-document build, and removes it at its live commit", () => {
    const hosts = adoptedHosts();
    const link = document.createElement("link");
    link.rel = "stylesheet";
    document.head.replaceChildren(link);
    const style = preparedStyle(STYLE_ID_1);
    const built = projectDocumentHost({
      document,
      container: document.createElement("div"),
      style,
      adoptedSheetsHost: hosts.resolve,
      replacesStylesheet: link,
    });
    if (!built.ok) throw new Error("build refused");
    expect(link.isConnected).toBe(true);
    const begun = beginPreparedProjectDocumentHostActivation(built.host, container);
    if (!begun.ok) throw new Error("activation refused");
    expect(hosts.sheetsFor(document)).toContain(style.sheet);
    expect(link.isConnected).toBe(true);
    expect(begun.activation.commit().ok).toBe(true);
    expect(link.isConnected).toBe(false);
  });

  it("rolls an adopted activation back to the server document: root and link kept, sheet removed", () => {
    const hosts = adoptedHosts();
    const { root, link } = serverRoot();
    const before = [...hosts.resolve(document)!.adoptedStyleSheets];
    const adopted = adoptProjectDocumentHost({
      document,
      container,
      element: root,
      replacesStylesheet: link,
      style: preparedStyle(STYLE_ID_1),
      adoptedSheetsHost: hosts.resolve,
    });
    if (!adopted.ok) throw new Error("adoption refused");
    const begun = beginPreparedProjectDocumentHostActivation(adopted.host, container);
    if (!begun.ok) throw new Error("activation refused");
    expect(begun.activation.rollback().ok).toBe(true);
    expect(sameSheets(hosts.sheetsFor(document), before)).toBe(true);
    expect([...container.children]).toEqual([root]);
    expect(link.isConnected).toBe(true);
    // The fallback disposes the adopted host: the server root and its link both leave.
    adopted.host.dispose();
    expect(root.isConnected).toBe(false);
    expect(link.isConnected).toBe(false);
  });

  it("refuses a root that is not an unowned marked direct child of the container", () => {
    const { root } = serverRoot();
    const nested = document.createElement("div");
    nested.setAttribute(APP_HOST_ATTRIBUTE, "");
    nested.setAttribute(APP_MOUNT_ATTRIBUTE, "");
    root.append(nested);
    const unmarked = document.createElement("div");
    container.append(unmarked);
    for (const element of [nested, unmarked]) {
      expect(
        adoptProjectDocumentHost({ document, container, element, style: preparedStyle() }),
      ).toMatchObject({
        ok: false,
        diagnostic: { code: "KST_STYLE_ACTIVATION_FAILED" },
      });
    }
    expect(
      adoptProjectDocumentHost({ document, container, element: root, style: preparedStyle() }).ok,
    ).toBe(true);
    expect(
      adoptProjectDocumentHost({ document, container, element: root, style: preparedStyle() }).ok,
    ).toBe(false);
  });

  it("restores a live adoptedStyleSheets array by its predecessor elements", () => {
    // Chrome's `document.adoptedStyleSheets` getter returns one live array that assignment mutates
    // in place, so a rollback that kept the array reference would restore nothing.
    const seed: ProjectStyleSheetLike = { replaceSync: () => {} };
    const live: ProjectStyleSheetLike[] = [seed];
    const liveHost: AdoptedSheetsHost = {
      get adoptedStyleSheets() {
        return live;
      },
      set adoptedStyleSheets(value: readonly ProjectStyleSheetLike[]) {
        live.splice(0, live.length, ...[...value]);
      },
    };
    const { root } = serverRoot();
    const adopted = adoptProjectDocumentHost({
      document,
      container,
      element: root,
      style: preparedStyle(STYLE_ID_1),
      adoptedSheetsHost: () => liveHost,
    });
    if (!adopted.ok) throw new Error("adoption refused");
    const begun = beginPreparedProjectDocumentHostActivation(adopted.host, container);
    if (!begun.ok) throw new Error("activation refused");
    expect(live).toHaveLength(2);
    expect(begun.activation.rollback().ok).toBe(true);
    expect(live).toEqual([seed]);
  });
});
