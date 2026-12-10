/**
 * The aggregate catalog product proof through the in-process project service on the checkout-built
 * authority: every family example and interaction in the document DOM, and an accepted successor
 * patch served without a page reload. `checker-catalog-dialog-service.test.ts` owns agent guidance,
 * the accepted Dialog, publication, restart equality, stylesheet variants, and KST_UNRESOLVED_IMPORT.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { solidCatalogFamilyProbes } from "../../catalog/src/solid-roster/guidance-examples";
import { nodeProjectRootFileSystem, validateProjectRoot } from "../../project-service/src/index";
import type { RunningNodeProjectService } from "../../project-service/src/node-project-service";
import {
  catalogExampleProjectFiles,
  createCheckoutProject,
  HOME_PAGE_PATH,
  prepareSharedCheckoutCatalogAuthority,
  removeCheckoutCatalogAuthority,
  writeTemplateFiles,
  type CheckoutCatalogAuthority,
  type ChromiumBrowser,
  type ChromiumPage,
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

/** Opens the family example's "Due" calendar, picks another day and reads the example's text. */
async function exerciseInstalledDatePicker(page: ChromiumPage): Promise<string> {
  const section = "#catalog-family-date-picker";
  const before = await page.evaluate((selector) => {
    const root = document.querySelector<HTMLElement>(selector);
    const trigger = root?.querySelector<HTMLButtonElement>(
      'button[aria-label="Open Due calendar"]',
    );
    if (root == null || trigger == null)
      throw new Error(`installed DatePicker trigger missing for ${selector}`);
    trigger.click();
    return root.textContent ?? "";
  }, section);
  await page.waitForFunction(
    () => document.querySelector('[role="dialog"] [role="grid"]') !== null,
  );
  const picked = await page.evaluate(() => {
    const day = document.querySelector<HTMLElement>(
      '[role="dialog"] [role="gridcell"] > [role="button"]:not([data-disabled]):not([data-outside-month]):not([data-selected])',
    );
    const iso = day?.getAttribute("data-value");
    if (day == null || iso == null || !/^\d{4}-\d{2}-\d{2}$/u.test(iso))
      throw new Error("installed DatePicker selectable day missing");
    day.click();
    return iso;
  });
  expect(before).not.toContain(`Due: ${picked}`);
  await page.waitForFunction(
    (args) =>
      document.querySelector(args.section)?.textContent?.includes(`Due: ${args.picked}`) === true,
    { section, picked },
  );
  return picked;
}

async function exerciseInstalledPagination(
  page: ChromiumPage,
  requireInitialPageOne: boolean,
): Promise<void> {
  await page.evaluate((requireInitial) => {
    const section = document.querySelector("#catalog-family-pagination");
    const nav = section?.querySelector<HTMLElement>("nav");
    if (nav === null || nav === undefined) throw new Error("installed Pagination nav missing");
    const current = nav.querySelector<HTMLButtonElement>('button[aria-current="page"]');
    if (requireInitial && current?.textContent?.trim() !== "1") {
      throw new Error(
        `installed Pagination did not start on page 1: ${current?.textContent ?? ""}; ` +
          `nav=${nav.outerHTML}`,
      );
    }
    const pageThree = [...nav.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "3",
    );
    if (pageThree === undefined) throw new Error("installed Pagination page 3 missing");
    pageThree.click();
  }, requireInitialPageOne);
  await page.waitForFunction(
    () =>
      document
        .querySelector('#catalog-family-pagination button[aria-current="page"]')
        ?.textContent?.trim() === "3",
  );
  await page.evaluate(() => {
    const nav = document.querySelector("#catalog-family-pagination nav");
    const next = [...(nav?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
      (button) => button.textContent?.trim() === "Next",
    );
    if (next === undefined) throw new Error("installed Pagination Next control missing");
    next.click();
  });
  await page.waitForFunction(
    () =>
      document
        .querySelector('#catalog-family-pagination button[aria-current="page"]')
        ?.textContent?.trim() === "4",
  );
}

async function exerciseInstalledCatalogInteractions(
  page: ChromiumPage,
  requireInitialState: boolean,
): Promise<void> {
  if (requireInitialState) {
    expect(
      await page.evaluate(
        () => document.querySelector("#catalog-family-date-picker")?.textContent ?? "",
      ),
    ).toContain("Due: 2026-10-23");
  }
  await exerciseInstalledDatePicker(page);

  const comboboxOption = requireInitialState ? "Banana" : "Apple";
  expect(
    await page.evaluate(
      () => document.querySelector<HTMLInputElement>("#catalog-family-combobox input")?.value ?? "",
    ),
  ).toBe(requireInitialState ? "" : "Banana");
  await page.evaluate(
    (query) => {
      const section = document.querySelector("#catalog-family-combobox");
      const control = section?.querySelector<HTMLElement>('[aria-label="Fruit"]');
      const trigger =
        control?.matches("button") === true
          ? control
          : control?.querySelector<HTMLButtonElement>("button");
      const input = control?.querySelector<HTMLInputElement>("input");
      if (trigger == null || input == null) throw new Error("installed Combobox controls missing");
      trigger.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          pointerType: "mouse",
          button: 0,
        }),
      );
      trigger.click();
      input.value = query;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    },
    requireInitialState ? "Ban" : "App",
  );
  await page.waitForFunction((selected) => {
    // The Command family example renders always-visible cmdk items, which are also options.
    const options = [...document.querySelectorAll<HTMLElement>('[role="option"]:not([cmdk-item])')];
    return options.length === 1 && options[0]?.textContent?.trim() === selected;
  }, comboboxOption);
  await page.evaluate((selected) => {
    const option = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]:not([cmdk-item])'),
    ].find((candidate) => candidate.textContent?.trim() === selected);
    if (option === undefined) throw new Error(`installed Combobox ${selected} option missing`);
    option.click();
  }, comboboxOption);
  await page.waitForFunction(
    (selected) =>
      document.querySelector<HTMLInputElement>("#catalog-family-combobox input")?.value ===
      selected,
    comboboxOption,
  );
  expect(
    await page.evaluate(
      () => document.querySelector<HTMLInputElement>("#catalog-family-combobox input")?.value ?? "",
    ),
  ).toBe(comboboxOption);

  await page.getByRole("button", { name: "Fruit" }).click();
  await page.waitForFunction(() =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].some(
      (option) => option.textContent?.trim() === "Banana",
    ),
  );
  await page.getByRole("option", { name: "Banana" }).click();
  await page.waitForFunction(
    () =>
      document
        .querySelector('#catalog-family-select [aria-label="Fruit"]')
        ?.textContent?.includes("Banana") === true,
  );
  expect(
    await page.evaluate(
      () =>
        document.querySelector<HTMLElement>('#catalog-family-select [aria-label="Fruit"]')
          ?.textContent ?? "",
    ),
  ).toContain("Banana");
  await page.getByRole("button", { name: "Fruit" }).click();
  await page.waitForFunction(() =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].some(
      (option) => option.textContent?.trim() === "Apple",
    ),
  );
  await page.getByRole("option", { name: "Apple" }).click();
  await page.waitForFunction(
    () =>
      document
        .querySelector('#catalog-family-select [aria-label="Fruit"]')
        ?.textContent?.includes("Apple") === true,
  );
  expect(
    await page.evaluate(
      () =>
        document.querySelector<HTMLElement>('#catalog-family-select [aria-label="Fruit"]')
          ?.textContent ?? "",
    ),
  ).toContain("Apple");

  await exerciseInstalledPagination(page, requireInitialState);
}

describe("checkout catalog aggregate product proof", () => {
  let authority!: CheckoutCatalogAuthority;

  beforeAll(async () => {
    authority = await prepareSharedCheckoutCatalogAuthority();
  }, 600_000);

  afterAll(() => {
    removeCheckoutCatalogAuthority(authority);
  });

  it("serves every catalog family and its successor patch in the normal document DOM", async () => {
    const projectPath = createCheckoutProject(authority, "project-catalog");
    const exampleFiles = catalogExampleProjectFiles();
    const initialSource = exampleFiles.find((file) => file.path === HOME_PAGE_PATH)?.content;
    if (initialSource === undefined) throw new Error("catalog example aggregate has no home page");
    const successorSource = initialSource.replace(
      '    <main id="catalog-examples">',
      '    <main id="catalog-examples" class="stage-b-successor">',
    );
    expect(successorSource).not.toBe(initialSource);
    writeFileSync(join(projectPath, "karst.config.json"), PATCH_ONLY_PGLITE_CONFIG);
    writeTemplateFiles(projectPath, exampleFiles);

    const harness = await publicationHarness();
    const found = await validateProjectRoot(projectPath, nodeProjectRootFileSystem);
    const agent = productAgent(found, "product");
    let running: RunningNodeProjectService | undefined;
    let browser: ChromiumBrowser | undefined;
    const phaseLog = projectPhaseLog(projectPath);
    try {
      running = await startCheckoutProjectService(projectPath, authority);
      expect(readFileSync(join(projectPath, HOME_PAGE_PATH), "utf8")).toBe(initialSource);

      const aggregatePublished = await harness.fetchPublishedProject(running.browserUrl);
      browser = await launchChrome();
      await withProjectBrowser({
        browser,
        browserUrl: running.browserUrl,
        phaseLog,
        expectedSelectors: ["#catalog-examples"],
        assertNoPageErrors: true,
        viewport: { width: 1200, height: 900 },
        run: async (page) => {
          await page.waitForFunction(() => document.querySelector("#catalog-examples") !== null);
          // The aggregate mounts before lazy families load and initial selection effects finish.
          await expect
            .poll(
              () =>
                page.evaluate(
                  (probes) =>
                    probes.flatMap(([familyId, probe]) => {
                      const section = document.querySelector(
                        `#catalog-family-${familyId.slice("family/".length)}`,
                      );
                      if (!(section instanceof HTMLElement)) return [`${familyId}:section`];
                      if ("text" in probe) {
                        return section.textContent?.includes(probe.text) === true
                          ? []
                          : [`${familyId}:text`];
                      }
                      return section.querySelector(probe.selector) === null
                        ? [`${familyId}:selector`]
                        : [];
                    }),
                  Object.entries(solidCatalogFamilyProbes),
                ),
              { timeout: 30_000 },
            )
            .toEqual([]);
          expect(
            await page.evaluate(
              () => document.querySelector("#catalog-usage-dialog")?.textContent ?? "",
            ),
          ).toContain("Open details");
          // The Lucide usage fragment: a barrel import renders its icon as SVG inside the Button.
          expect(
            await page.evaluate(() => {
              const button = document.querySelector("#catalog-usage-icon button");
              return {
                text: button?.textContent,
                icon: button?.querySelector("svg.lucide-bell.size-4") !== null,
              };
            }),
          ).toEqual({ text: "Notifications", icon: true });

          await exerciseInstalledCatalogInteractions(page, true);

          const pageStateBeforeSuccessor = await page.evaluate(() => ({
            href: location.href,
            timeOrigin: performance.timeOrigin,
          }));
          await agent.attach();
          const successor = await agent.applyPatch(
            104,
            replaceFilePatch(HOME_PAGE_PATH, initialSource, successorSource),
          );
          await assertAcceptedPatchBecomesServed(found, successor, "installed catalog successor");
          expect(readFileSync(join(projectPath, HOME_PAGE_PATH), "utf8")).toBe(successorSource);
          const successorPublished = await harness.fetchPublishedProject(running!.browserUrl);
          expect(successorPublished.revisionDigest).not.toBe(aggregatePublished.revisionDigest);
          await page.waitForFunction(
            () => document.querySelector("main#catalog-examples.stage-b-successor") !== null,
          );
          expect(
            await page.evaluate(() => ({
              href: location.href,
              timeOrigin: performance.timeOrigin,
            })),
          ).toEqual(pageStateBeforeSuccessor);
          await exerciseInstalledCatalogInteractions(page, false);
          await agent.detach();

          await page.evaluate(() => {
            const button = document.querySelector("#catalog-family-toast button");
            if (!(button instanceof HTMLButtonElement))
              throw new Error("toast example button missing");
            button.click();
          });
          await page.waitForFunction(
            () => document.body.textContent?.includes("Reminder") === true,
          );
          await page.evaluate(() => {
            const button = document.querySelector("#catalog-family-dialog button");
            if (!(button instanceof HTMLButtonElement))
              throw new Error("dialog example button missing");
            button.click();
          });
          await page.waitForFunction(
            () =>
              document
                .querySelector('[role="dialog"]')
                ?.textContent?.includes("Additional information.") === true,
          );
        },
      });

      await browser.close();
      browser = undefined;
      await running.close();
      running = undefined;
    } finally {
      await agent.detach().catch(() => undefined);
      await browser?.close().catch(() => undefined);
      await running?.close().catch(() => undefined);
    }
  }, 600_000);
});
