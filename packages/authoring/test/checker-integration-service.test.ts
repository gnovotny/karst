/**
 * Installed checker product proofs through the in-process project service on the checkout-built
 * authority: the getter-return source and the native intrinsic refusals, admission, and
 * publication on one service under the local default checker (tsrs), the same refusal and
 * admission under `admission.typeChecker: "strada"`, and the default starter's
 * catalog usage in the normal document DOM. The native intrinsic runtime DOM is proven against stock Solid by client-executor
 * native-intrinsic-conformance.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { NATIVE_INTRINSIC_SOURCE } from "../../client-compiler/test/native-intrinsic-fixture";
import { solidCatalogUsageFragments } from "../../catalog/src/solid-roster/guidance-examples";
import { nodeProjectRootFileSystem, validateProjectRoot } from "../../project-service/src/index";
import type { RunningNodeProjectService } from "../../project-service/src/node-project-service";
import { S2_INSTALLED_GETTER_SOURCE } from "./fixtures/s2-installed-getter-source";
import {
  HOME_PAGE_PATH,
  NATIVE_INTRINSIC_INVALID_SOURCES,
  createCheckoutProject,
  prepareSharedCheckoutCatalogAuthority,
  removeCheckoutCatalogAuthority,
  usageFragmentComponentSource,
  writeTemplateFiles,
  type CheckoutCatalogAuthority,
  type ChromiumBrowser,
} from "./checker-integration-fixture";
import {
  PATCH_ONLY_PGLITE_CONFIG,
  assertAcceptedPatchBecomesServed,
  launchChrome,
  productAgent,
  projectPhaseLog,
  publicationHarness,
  replaceFilePatch,
  startCheckoutProjectService,
  withProjectBrowser,
} from "./checker-integration-service-fixture";

function installedNativeIntrinsicSource(source: string): string {
  const rewrites = Object.freeze([
    ["  let callbackRefRan = false;\n", ""],
    [
      "    const atNativeTime = variableRef === event.currentTarget && callbackRefRan;",
      '    const atNativeTime = event.currentTarget.tagName === "BUTTON";',
    ],
    ["      callbackRefRan = true;\n", ""],
    [
      '      const atNativeTime = event.currentTarget.tagName === "BUTTON" && callbackRefRan;',
      '      const atNativeTime = event.currentTarget.tagName === "BUTTON";',
    ],
  ] as const);
  let installed = source;
  for (const [before, after] of rewrites) {
    if (!installed.includes(before))
      throw new TypeError("native intrinsic installed fixture rewrite is stale");
    installed = installed.replace(before, after);
  }
  return installed;
}

const INSTALLED_NATIVE_INTRINSIC_SOURCE = installedNativeIntrinsicSource(NATIVE_INTRINSIC_SOURCE);

/**
 * The getter-return source as the starter's home page: `src/app.tsx` renders the Router and
 * imports the stylesheet.
 */
const GETTER_PAGE_SOURCE = S2_INSTALLED_GETTER_SOURCE.replace('import "./app.css";\n', "");

/**
 * What a publication of the starter with one of these home pages requests: the entry imports
 * `@solidjs/meta` (the app's `<Title>` and `<Meta>`) and `karst/catalog` (`provideApp`), the
 * file-pages Router module `@solidjs/router/fs`, and the service wraps the entry in `karst/helm`.
 */
const STARTER_SPECIFIERS = [
  "@solidjs/meta",
  "@solidjs/router",
  "@solidjs/router/fs",
  "karst/catalog",
  "karst/helm",
];

/** A home page rendering one catalog usage fragment. */
function usageFragmentProjectSource(fragment: string): string {
  const component = usageFragmentComponentSource(fragment, "CatalogUsageExample");
  return `${component}\nexport default CatalogUsageExample;\n`;
}

describe("checkout catalog project service", () => {
  let authority!: CheckoutCatalogAuthority;

  beforeAll(async () => {
    authority = await prepareSharedCheckoutCatalogAuthority();
  }, 600_000);

  afterAll(() => {
    removeCheckoutCatalogAuthority(authority);
  });

  it("proves getter return and no-database native intrinsic refusal, admission, and publication on one service", async () => {
    const projectPath = createCheckoutProject(authority, "project-s2-native-intrinsic");
    const baselineSource = readFileSync(join(projectPath, HOME_PAGE_PATH), "utf8");
    // This journey asserts native getter emission as well as its browser behavior.
    writeFileSync(
      join(projectPath, "karst.config.json"),
      `${JSON.stringify({
        ...JSON.parse(PATCH_ONLY_PGLITE_CONFIG),
        execution: { defaultExecutor: "esm" },
      })}\n`,
    );
    expect(authority.runtime.installedGraphIdentity).toMatch(/^b3:[0-9a-f]{32}$/u);
    expect(GETTER_PAGE_SOURCE).toContain("function expose() { return draft; }");
    expect(GETTER_PAGE_SOURCE).toContain("subscribe(expose())");

    const harness = await publicationHarness();
    const found = await validateProjectRoot(projectPath, nodeProjectRootFileSystem);
    const agent = productAgent(found, "S2 getter-return and native intrinsic");
    let running: RunningNodeProjectService | undefined;
    try {
      running = await startCheckoutProjectService(projectPath, authority);
      await agent.attach();
      const baselinePublished = await harness.fetchPublishedProject(running.browserUrl);
      expect(readFileSync(join(projectPath, HOME_PAGE_PATH), "utf8")).toBe(baselineSource);

      const accepted = await agent.applyPatch(
        401,
        replaceFilePatch(HOME_PAGE_PATH, baselineSource, GETTER_PAGE_SOURCE),
      );
      console.info("S2 MCP apply result", JSON.stringify(accepted));
      await assertAcceptedPatchBecomesServed(found, accepted, "S2 getter-return patch");
      expect(readFileSync(join(projectPath, HOME_PAGE_PATH), "utf8")).toBe(GETTER_PAGE_SOURCE);

      const published = await harness.fetchPublishedProject(running.browserUrl);
      // The version names the entry carrier `src/app.tsx`, which a home-page edit leaves unchanged.
      expect(published.versionId).toBe(baselinePublished.versionId);
      expect(published.revisionDigest).not.toBe(baselinePublished.revisionDigest);
      expect(published.publicationRef).not.toBe(baselinePublished.publicationRef);
      const moduleText = published.moduleBytes.toString("utf8");
      expect(moduleText).toMatch(/function expose\(\)\s*\{\s*return draft;\s*\}/);
      expect(moduleText).toContain("subscribe(expose())");
      expect(moduleText).not.toMatch(/function expose\(\)\s*\{\s*return draft\(\);\s*\}/);
      expect(moduleText).not.toMatch(
        /function expose\(\)\s*\{\s*return \(\)\s*=>\s*draft\(\);\s*\}/,
      );
      expect(moduleText).not.toContain("subscribe(expose()())");
      expect(moduleText).not.toMatch(/subscribe\(\(\)\s*=>\s*draft\(\)\)/);
      // The served revision names the acquired candidate; its specifiers are the publication's.
      const served = await harness.servedEcosystemModule(
        { projectPath },
        running.browserUrl,
        published,
      );
      console.info(
        "S2 delivered artifact receipt",
        JSON.stringify({
          versionId: published.versionId,
          publicationRef: published.publicationRef,
          revisionDigest: published.revisionDigest,
          stylesheetDigest: published.stylesheetDigest,
        }),
      );
      expect(served.candidate.sortedRequestedSpecifiers).toEqual(STARTER_SPECIFIERS);

      let browser: ChromiumBrowser | undefined;
      try {
        browser = await launchChrome();
        const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
        const pageErrors: string[] = [];
        page.on("pageerror", (error) => pageErrors.push(error.message));
        await page.goto(running.browserUrl);
        await page.waitForFunction(() => document.querySelector("#s2-getter-return") !== null);
        const initial = await page.evaluate(() => {
          const cell = (id: string) => {
            const section = document.getElementById(id);
            if (section === null) throw new Error(`S2 cell ${id} missing`);
            return {
              identity: section.querySelector('[data-part="identity"]')?.textContent ?? "",
              value: section.querySelector('[data-part="value"]')?.textContent ?? "",
              subscribed: section.querySelector('[data-part="subscribed"]')?.textContent ?? "",
              cleanup: section.querySelector('[data-part="cleanup"]')?.textContent ?? "",
            };
          };
          return { a: cell("cell-a"), b: cell("cell-b") };
        });
        expect(initial).toEqual({
          a: { identity: "same", value: "alpha", subscribed: "alpha", cleanup: "live" },
          b: { identity: "same", value: "alpha", subscribed: "alpha", cleanup: "live" },
        });

        await page.evaluate(() => {
          const button = document.querySelector<HTMLButtonElement>('#cell-a [data-part="update"]');
          if (button === null) throw new Error("S2 cell-a update missing");
          button.click();
        });
        await page.waitForFunction(
          () =>
            document.querySelector('#cell-a [data-part="value"]')?.textContent === "alpha-later",
        );
        const updated = await page.evaluate(() => ({
          a: {
            identity: document.querySelector('#cell-a [data-part="identity"]')?.textContent ?? "",
            value: document.querySelector('#cell-a [data-part="value"]')?.textContent ?? "",
            subscribed:
              document.querySelector('#cell-a [data-part="subscribed"]')?.textContent ?? "",
          },
          b: {
            identity: document.querySelector('#cell-b [data-part="identity"]')?.textContent ?? "",
            value: document.querySelector('#cell-b [data-part="value"]')?.textContent ?? "",
            subscribed:
              document.querySelector('#cell-b [data-part="subscribed"]')?.textContent ?? "",
          },
        }));
        expect(updated).toEqual({
          a: { identity: "same", value: "alpha-later", subscribed: "alpha" },
          b: { identity: "same", value: "alpha", subscribed: "alpha" },
        });

        await page.evaluate(() => {
          const button = document.querySelector<HTMLButtonElement>('#cell-a [data-part="dispose"]');
          if (button === null) throw new Error("S2 cell-a dispose missing");
          button.click();
        });
        await page.waitForFunction(
          () => document.querySelector('#cell-a [data-part="cleanup"]')?.textContent === "cleaned",
        );
        await page.evaluate(() => {
          const button = document.querySelector<HTMLButtonElement>('#cell-b [data-part="update"]');
          if (button === null) throw new Error("S2 cell-b update missing");
          button.click();
        });
        await page.waitForFunction(
          () => document.querySelector('#cell-b [data-part="value"]')?.textContent === "beta-later",
        );
        const disposed = await page.evaluate(() => ({
          a: {
            identity: document.querySelector('#cell-a [data-part="identity"]')?.textContent ?? "",
            value: document.querySelector('#cell-a [data-part="value"]')?.textContent ?? "",
            subscribed:
              document.querySelector('#cell-a [data-part="subscribed"]')?.textContent ?? "",
            cleanup: document.querySelector('#cell-a [data-part="cleanup"]')?.textContent ?? "",
          },
          b: {
            identity: document.querySelector('#cell-b [data-part="identity"]')?.textContent ?? "",
            value: document.querySelector('#cell-b [data-part="value"]')?.textContent ?? "",
            cleanup: document.querySelector('#cell-b [data-part="cleanup"]')?.textContent ?? "",
          },
        }));
        expect(disposed).toEqual({
          a: {
            identity: "same",
            value: "alpha-later",
            subscribed: "alpha-later",
            cleanup: "cleaned",
          },
          b: { identity: "same", value: "beta-later", cleanup: "live" },
        });
        expect(pageErrors).toEqual([]);
      } finally {
        await browser?.close();
      }

      // Native intrinsic on the same service: each refusal leaves the getter-return source and publication
      // untouched; admission then replaces the home page.
      for (const [index, [name, invalidSource]] of NATIVE_INTRINSIC_INVALID_SOURCES.entries()) {
        const refused = await agent.applyPatch(
          301 + index,
          replaceFilePatch(HOME_PAGE_PATH, GETTER_PAGE_SOURCE, invalidSource),
        );
        expect(refused).toMatchObject({
          revision: 1,
          target: { kind: "project" },
          status: "drafted",
          draft: { dirty: true },
          diagnostics: expect.arrayContaining([
            expect.objectContaining({
              code: "KST_TYPE_ERROR",
              fault: "user",
              repair: expect.objectContaining({
                id: "resolve-type-error",
                params: expect.objectContaining({ tsCode: expect.any(Number) }),
              }),
            }),
          ]),
        });
        expect(readFileSync(join(projectPath, HOME_PAGE_PATH), "utf8"), name).toBe(
          GETTER_PAGE_SOURCE,
        );
        expect(await harness.fetchPublishedProject(running.browserUrl), name).toEqual(published);
        const working = await agent.mcp().call(50_000 + index, "source_read", {
          selections: [{ path: HOME_PAGE_PATH, lineCount: 1000 }],
        });
        expect(working).toMatchObject({ draft: { dirty: true }, rows: [{ text: invalidSource }] });
        const discarded = await agent.mcp().call(60_000 + index, "discard_draft", {});
        expect(discarded).toMatchObject({ status: "discarded", draft: { dirty: false } });
      }
      // With no selection the retained checker is the native tsrs executable, launched as a child
      // of this service process, never a TypeScript CLI or the Strada server.
      const children = execFileSync("ps", ["-o", "args=", "--ppid", String(process.pid)], {
        encoding: "utf8",
      });
      expect(children).toMatch(/\/tsrs --lsp --stdio/u);
      expect(children).not.toMatch(/\/tsc --lsp --stdio|strada-lsp-server/u);

      const nativeAccepted = await agent.applyPatch(
        305,
        replaceFilePatch(HOME_PAGE_PATH, GETTER_PAGE_SOURCE, INSTALLED_NATIVE_INTRINSIC_SOURCE),
      );
      await assertAcceptedPatchBecomesServed(found, nativeAccepted, "native intrinsic patch");
      expect(readFileSync(join(projectPath, HOME_PAGE_PATH), "utf8")).toBe(
        INSTALLED_NATIVE_INTRINSIC_SOURCE,
      );
      const nativePublished = await harness.fetchPublishedProject(running.browserUrl);
      expect(nativePublished.versionId).toBe(published.versionId);
      expect(nativePublished.publicationRef).not.toBe(published.publicationRef);
      const nativeServed = await harness.servedEcosystemModule(
        { projectPath },
        running.browserUrl,
        nativePublished,
      );
      expect(nativeServed.candidate.sortedRequestedSpecifiers).toEqual(STARTER_SPECIFIERS);
      // Native intrinsic runtime DOM behavior is proven against stock Solid in
      // client-compiler/test/native-intrinsic-conformance.test.ts.
      await agent.detach();
      await running.close();
      running = undefined;
    } finally {
      await agent.detach().catch(() => undefined);
      await running?.close().catch(() => undefined);
    }
  }, 600_000);

  // A local project that selects Strada gets the same refusal and admission from that checker.
  // Only the checker differs from the case above (whose default checker is tsrs), so it repeats
  // one refusal and the native admission without the getter-return browser checks.
  it.each([
    // The Strada server, run by Node with the release's TypeScript 6 compiler directory.
    {
      checker: "strada",
      child: /strada-lsp-server\.js --compiler-directory \S+\/typescript\b/u,
      other: /--lsp --stdio/u,
    },
  ] as const)(
    "refuses a type error and admits its repair under a selected $checker checker",
    async ({ checker, child, other }) => {
      const projectPath = createCheckoutProject(authority, `project-${checker}-native-intrinsic`);
      const baselineSource = readFileSync(join(projectPath, HOME_PAGE_PATH), "utf8");
      writeFileSync(
        join(projectPath, "karst.config.json"),
        `${JSON.stringify({
          ...(JSON.parse(PATCH_ONLY_PGLITE_CONFIG) as object),
          admission: { typeChecker: checker },
        })}\n`,
      );
      const harness = await publicationHarness();
      const found = await validateProjectRoot(projectPath, nodeProjectRootFileSystem);
      const agent = productAgent(found, `${checker} native intrinsic`);
      let running: RunningNodeProjectService | undefined;
      try {
        running = await startCheckoutProjectService(projectPath, authority);
        await agent.attach();
        const baselinePublished = await harness.fetchPublishedProject(running.browserUrl);
        const [name, invalidSource] = NATIVE_INTRINSIC_INVALID_SOURCES[0]!;
        const refused = await agent.applyPatch(
          501,
          replaceFilePatch(HOME_PAGE_PATH, baselineSource, invalidSource),
        );
        expect(refused, name).toMatchObject({
          revision: 1,
          target: { kind: "project" },
          status: "drafted",
          draft: { dirty: true },
          diagnostics: expect.arrayContaining([
            expect.objectContaining({
              code: "KST_TYPE_ERROR",
              fault: "user",
              repair: expect.objectContaining({
                id: "resolve-type-error",
                params: expect.objectContaining({ tsCode: expect.any(Number) }),
              }),
            }),
          ]),
        });
        // The retained checker is the selected one, launched as a child of this service process.
        const children = execFileSync("ps", ["-o", "args=", "--ppid", String(process.pid)], {
          encoding: "utf8",
        });
        expect(children).toMatch(child);
        expect(children).not.toMatch(other);
        expect(readFileSync(join(projectPath, HOME_PAGE_PATH), "utf8"), name).toBe(baselineSource);
        expect(await harness.fetchPublishedProject(running.browserUrl), name).toEqual(
          baselinePublished,
        );
        expect(await agent.mcp().call(50_100, "discard_draft", {})).toMatchObject({
          status: "discarded",
          draft: { dirty: false },
        });

        const accepted = await agent.applyPatch(
          502,
          replaceFilePatch(HOME_PAGE_PATH, baselineSource, INSTALLED_NATIVE_INTRINSIC_SOURCE),
        );
        await assertAcceptedPatchBecomesServed(
          found,
          accepted,
          `${checker} native intrinsic patch`,
        );
        expect(readFileSync(join(projectPath, HOME_PAGE_PATH), "utf8")).toBe(
          INSTALLED_NATIVE_INTRINSIC_SOURCE,
        );
        const published = await harness.fetchPublishedProject(running.browserUrl);
        expect(published.versionId).toBe(baselinePublished.versionId);
        expect(published.publicationRef).not.toBe(baselinePublished.publicationRef);
        await agent.detach();
        await running.close();
        running = undefined;
      } finally {
        await agent.detach().catch(() => undefined);
        await running?.close().catch(() => undefined);
      }
    },
    300_000,
  );

  it("publishes the default starter's catalog usage through the document DOM", async () => {
    const defaultProjectPath = createCheckoutProject(authority, "project-default-usage");
    const simpleUsageSource = usageFragmentProjectSource(solidCatalogUsageFragments[0]!);
    writeTemplateFiles(defaultProjectPath, [{ path: HOME_PAGE_PATH, content: simpleUsageSource }]);

    const harness = await publicationHarness();
    let running: RunningNodeProjectService | undefined;
    try {
      running = await startCheckoutProjectService(defaultProjectPath, authority);
      const defaultPublished = await harness.fetchPublishedProject(running.browserUrl);
      expect(defaultPublished.stylesheetBytes.toString("utf8")).toMatch(
        /\.border-input(?:,|\s*\{)/u,
      );
      await withProjectBrowser({
        browserUrl: running.browserUrl,
        phaseLog: projectPhaseLog(defaultProjectPath),
        expectedSelectors: ["[data-project-application] button"],
        assertNoPageErrors: true,
        run: async (page) => {
          await page.waitForFunction(
            () =>
              document
                .querySelector("[data-project-application]")
                ?.textContent?.includes("Continue") === true,
          );
          const observed = await page.evaluate(() => {
            // Controls and its resize handle are outside the application mount.
            const button = document.querySelector("[data-project-application] button");
            if (!(button instanceof HTMLButtonElement))
              throw new Error("default starter Button did not render");
            return {
              rootIsDocument: button.getRootNode() === document,
              // Chrome's own button has a default cursor and square corners.
              cursor: getComputedStyle(button).cursor,
              radius: getComputedStyle(button).borderTopLeftRadius,
            };
          });
          // The published catalog stylesheet styles the starter's Button in the document.
          expect(observed.rootIsDocument).toBe(true);
          expect(observed.cursor).toBe("pointer");
          expect(observed.radius).not.toBe("0px");
        },
      });
      await running.close();
      running = undefined;
    } finally {
      await running?.close().catch(() => undefined);
    }
  }, 300_000);
});
