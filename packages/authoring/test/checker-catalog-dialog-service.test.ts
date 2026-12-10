/**
 * The catalog Dialog product proof through the in-process project service on the checkout-built
 * authority, on a fresh empty-starter project: agent guidance, the accepted Dialog in the document
 * DOM, publication with the catalog ecosystem, restart equality, stylesheet variants, and the
 * KST_UNRESOLVED_IMPORT missing-export refusal. `checker-catalog-service.test.ts` owns the all-families aggregate.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownSourceTargetBasisV1 } from "../../authoring-surface/src/source-target-contract";

import { nodeProjectRootFileSystem, validateProjectRoot } from "../../project-service/src/index";
import type { RunningNodeProjectService } from "../../project-service/src/node-project-service";
import {
  CATALOG_SPECIFIER,
  MISSING_CATALOG_EXPORT,
  createCheckoutProject,
  dialogExample,
  HOME_PAGE_PATH,
  prepareSharedCheckoutCatalogAuthority,
  removeCheckoutCatalogAuthority,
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
  replaceAndAddPatch,
  replaceAndDeletePatch,
  replaceFilePatch,
  startCheckoutProjectService,
  withProjectBrowser,
  type Published,
} from "./checker-integration-service-fixture";

describe("checkout catalog Dialog product proof", () => {
  let authority!: CheckoutCatalogAuthority;

  beforeAll(async () => {
    authority = await prepareSharedCheckoutCatalogAuthority();
  }, 600_000);

  afterAll(() => {
    removeCheckoutCatalogAuthority(authority);
  });

  it("proves the catalog Dialog through MCP, publication, restart, and normal document DOM", async () => {
    const projectPath = createCheckoutProject(authority, "project-catalog-dialog");
    const catalogProject = Object.freeze({ projectPath });
    // The Dialog is the home page; `src/app.tsx` renders the Router and imports the stylesheet.
    const initialSource = readFileSync(join(projectPath, HOME_PAGE_PATH), "utf8");
    const appSource = readFileSync(join(projectPath, "src/app.tsx"), "utf8");
    const acceptedSource = dialogExample("Open accepted", "Accepted Dialog");
    // The starter's file-pages Router module imports `@solidjs/router/fs`; its entry renders the
    // app's `<Title>` and `<Meta>` from `@solidjs/meta`.
    const expectedSpecifiers = [
      "@solidjs/meta",
      "@solidjs/router",
      "@solidjs/router/fs",
      CATALOG_SPECIFIER,
      "karst/helm",
    ];
    expect(acceptedSource).not.toBe(initialSource);
    writeFileSync(join(projectPath, "karst.config.json"), PATCH_ONLY_PGLITE_CONFIG);

    const harness = await publicationHarness();
    const found = await validateProjectRoot(projectPath, nodeProjectRootFileSystem);
    const agent = productAgent(found, "product");
    let running: RunningNodeProjectService | undefined;
    let browser: ChromiumBrowser | undefined;
    const phaseLog = projectPhaseLog(projectPath);
    const assertPublishedUnchanged = async (prior: Published): Promise<void> => {
      if (running === undefined) throw new Error("project service is not running");
      const observed = await harness.fetchPublishedProject(running.browserUrl);
      expect(observed.publicationRef).toBe(prior.publicationRef);
      expect(observed.versionId).toBe(prior.versionId);
      expect(observed.revisionDigest).toBe(prior.revisionDigest);
      expect(observed.stylesheetDigest).toBe(prior.stylesheetDigest);
    };
    try {
      running = await startCheckoutProjectService(projectPath, authority);
      expect(readFileSync(join(projectPath, HOME_PAGE_PATH), "utf8")).toBe(initialSource);

      const firstGrant = await agent.attach();
      expect(firstGrant.protocolIds).toEqual(["patch"]);
      expect(firstGrant.manifest.tools.map((tool) => tool.name)).toEqual(
        expect.arrayContaining(["apply_patch", "get_guidance"]),
      );
      expect(await agent.mcp().listTools()).toEqual(
        expect.arrayContaining(["apply_patch", "get_guidance"]),
      );
      const catalogIndex = await agent.mcp().call(101, "get_guidance", { topic: "catalog" });
      const dialogGuidance = await agent.mcp().call(102, "get_guidance", {
        topic: "catalog",
        section: "component/dialog",
      });
      expect(catalogIndex).toMatchObject({
        outcome: "served",
        value: { text: expect.stringContaining("family/dialog"), version: expect.any(String) },
      });
      expect(dialogGuidance).toMatchObject({
        outcome: "served",
        value: {
          text: expect.stringContaining("defaultOpen?: boolean | undefined;"),
          version: expect.any(String),
        },
      });
      expect(firstGrant.prompt).not.toContain("defaultOpen?: boolean | undefined;");

      const accepted = await agent.applyPatch(
        103,
        replaceFilePatch(HOME_PAGE_PATH, initialSource, acceptedSource),
      );
      await assertAcceptedPatchBecomesServed(found, accepted, "installed catalog accepted source");
      const acceptedBasis = ownSourceTargetBasisV1(accepted.savedBasis, { kind: "project" });
      if (acceptedBasis.kind !== "project") throw new Error("expected saved project basis");
      const acceptedSeq = acceptedBasis.snapshot.head.seq;
      expect(readFileSync(join(projectPath, HOME_PAGE_PATH), "utf8")).toBe(acceptedSource);
      const published = await harness.fetchPublishedProject(running.browserUrl);
      expect(published.stylesheetBytes.toString("utf8")).toMatch(/\.fixed\s*\{/u);
      expect(published.stylesheetBytes.toString("utf8")).toMatch(/\.bg-background(?:,|\s*\{)/u);
      const servedEcosystem = await harness.servedEcosystemModule(
        catalogProject,
        running.browserUrl,
        published,
      );

      browser = await launchChrome();
      await withProjectBrowser({
        browser,
        browserUrl: running.browserUrl,
        phaseLog,
        expectedSelectors: ['[role="dialog"]'],
        run: async (page) => {
          await page.waitForFunction(
            () => document.body.textContent?.includes("Open accepted") === true,
          );
          // Helm starts closed in a fresh tab, so it does not overlap the authored Dialog (BUG-029).
          await page
            .locator('[data-helm-shell][data-state="closed"]')
            .waitFor({ state: "attached" });
          await page.getByRole("button", { name: "Open accepted" }).click();
          await page.waitForFunction(
            () => document.body.textContent?.includes("Accepted Dialog") === true,
          );
          const observed = await page.evaluate(() => {
            const dialog = document.querySelector('[role="dialog"]');
            if (!(dialog instanceof HTMLElement))
              throw new Error("installed Dialog did not render");
            // The overlay is fixed over the viewport and centres the dialog in it.
            const overlay = dialog.parentElement!;
            const box = overlay.getBoundingClientRect();
            const panel = dialog.getBoundingClientRect();
            return {
              rootIsDocument: dialog.getRootNode() === document,
              anyShadow: [...document.querySelectorAll("*")].some(
                (element) => element.shadowRoot !== null,
              ),
              overlayPosition: getComputedStyle(overlay).position,
              overlayBox: [box.left, box.top, box.width, box.height],
              viewport: [
                0,
                0,
                document.documentElement.clientWidth,
                document.documentElement.clientHeight,
              ],
              centred:
                Math.abs(panel.left + panel.width / 2 - (box.left + box.width / 2)) <= 1 &&
                Math.abs(panel.top + panel.height / 2 - (box.top + box.height / 2)) <= 1,
              backgroundColor: getComputedStyle(dialog).backgroundColor,
            };
          });
          expect(observed).toMatchObject({
            rootIsDocument: true,
            anyShadow: false,
            overlayPosition: "fixed",
            overlayBox: observed.viewport,
            centred: true,
          });
          expect(observed.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
        },
      });
      await browser.close();
      browser = undefined;

      const initialManifestDigest = firstGrant.manifestDigest;
      const initialPromptDigest = firstGrant.promptDigest;
      await agent.detach();
      const acceptedGrant = await agent.attach();
      expect(acceptedGrant.manifestDigest).toBe(initialManifestDigest);
      expect(acceptedGrant.promptDigest).not.toBe(initialPromptDigest);
      const acceptedPromptDigest = acceptedGrant.promptDigest;
      await agent.detach();
      await running.close();
      running = undefined;
      // Stopped, so the history read can take the lease: the acquired candidate, the accepted
      // publication and the served bytes are one ecosystem module requested by these specifiers.
      const [publication] = await harness.readInstalledPublications(projectPath, [
        { head: acceptedBasis.snapshot.head, publicationRef: published.publicationRef },
      ]);
      harness.assertEcosystemPublicationBytes({
        receipt: publication!.receipt,
        files: publication!.material.files,
        ...servedEcosystem,
        expectedSpecifiers,
      });
      running = await startCheckoutProjectService(projectPath, authority);
      const restartedGrant = await agent.attach();
      expect(restartedGrant.manifestDigest).toBe(initialManifestDigest);
      expect(restartedGrant.promptDigest).toBe(acceptedPromptDigest);
      const restartedIndex = await agent.mcp().call(201, "get_guidance", { topic: "catalog" });
      expect(restartedIndex).toEqual(catalogIndex);
      const restartedPublished = await harness.fetchPublishedProject(running.browserUrl);
      expect(restartedPublished).toEqual(published);
      expect(
        await harness.servedEcosystemModule(catalogProject, running.browserUrl, restartedPublished),
      ).toEqual(servedEcosystem);

      const noStyleSource = appSource.replace('import "./app.css";\n', "");
      expect(noStyleSource).not.toBe(appSource);
      const noStyleAccepted = await agent.applyPatch(
        202,
        replaceAndDeletePatch("src/app.tsx", appSource, noStyleSource, "src/app.css"),
      );
      await assertAcceptedPatchBecomesServed(
        found,
        noStyleAccepted,
        "installed catalog source without authored CSS",
      );
      expect(readFileSync(join(projectPath, "src/app.tsx"), "utf8")).toBe(noStyleSource);
      expect(() => readFileSync(join(projectPath, "src/app.css"), "utf8")).toThrow();
      const noStylePublished = await harness.fetchPublishedProject(running.browserUrl);
      expect(noStylePublished.revisionDigest).not.toBe(published.revisionDigest);
      expect(noStylePublished.stylesheetBytes.toString("utf8")).toMatch(
        /\.bg-background(?:,|\s*\{)/u,
      );

      const minimalCss = '@import "tailwindcss";\n';
      const minimalCssAccepted = await agent.applyPatch(
        203,
        replaceAndAddPatch("src/app.tsx", noStyleSource, appSource, "src/app.css", minimalCss),
      );
      await assertAcceptedPatchBecomesServed(
        found,
        minimalCssAccepted,
        "installed catalog source with minimal CSS",
      );
      expect(readFileSync(join(projectPath, "src/app.tsx"), "utf8")).toBe(appSource);
      expect(readFileSync(join(projectPath, "src/app.css"), "utf8")).toBe(minimalCss);
      const minimalCssPublished = await harness.fetchPublishedProject(running.browserUrl);
      expect(minimalCssPublished.revisionDigest).not.toBe(noStylePublished.revisionDigest);
      expect(minimalCssPublished.stylesheetBytes.toString("utf8")).toMatch(
        /\.bg-background(?:,|\s*\{)/u,
      );

      const missingExportSource = acceptedSource.replaceAll(
        "DialogContent",
        MISSING_CATALOG_EXPORT,
      );
      const missingExportAccepted = await agent.applyPatch(
        204,
        replaceFilePatch(HOME_PAGE_PATH, acceptedSource, missingExportSource),
      );
      // Invalid Patch source stays drafted; its diagnostic locates the first missing export.
      const candidateStart = missingExportSource.indexOf(MISSING_CATALOG_EXPORT);
      const beforeCandidate = missingExportSource.slice(0, candidateStart).split("\n");
      const candidateLine = beforeCandidate.length;
      const candidateColumn = beforeCandidate.at(-1)!.length + 1;
      expect(missingExportAccepted, JSON.stringify(missingExportAccepted)).toMatchObject({
        status: "drafted",
        draft: { dirty: true, invalidated: false },
        basis: { kind: "project", snapshot: { head: { seq: acceptedSeq + 2 } } },
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            code: "KST_UNRESOLVED_IMPORT",
            fault: "user",
            message: expect.stringContaining(
              `(candidate ${HOME_PAGE_PATH}:${candidateLine}:${candidateColumn})`,
            ),
            repair: {
              id: "fix-import",
              params: {
                name: MISSING_CATALOG_EXPORT,
                candidates: expect.any(Array),
                omittedCandidates: expect.any(Number),
                candidateFile: HOME_PAGE_PATH,
                candidateStart,
                candidateEnd: candidateStart + MISSING_CATALOG_EXPORT.length,
                candidateLine,
                candidateColumn,
              },
            },
          }),
        ]),
      });
      const missingExportDiagnostic = (
        missingExportAccepted.diagnostics as ReadonlyArray<{
          readonly code: string;
          readonly repair?: { readonly params?: { readonly candidates?: unknown[] } };
        }>
      ).find((diagnostic) => diagnostic.code === "KST_UNRESOLVED_IMPORT");
      expect(missingExportDiagnostic?.repair?.params?.candidates).toHaveLength(40);
      expect(readFileSync(join(projectPath, HOME_PAGE_PATH), "utf8")).toBe(acceptedSource);
      await assertPublishedUnchanged(minimalCssPublished);

      await agent.detach();
      await running.close();
      running = undefined;
    } finally {
      await agent.detach().catch(() => undefined);
      await browser?.close().catch(() => undefined);
      await running?.close().catch(() => undefined);
    }
  }, 600_000);
});
