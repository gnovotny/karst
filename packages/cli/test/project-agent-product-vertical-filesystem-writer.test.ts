import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { nodeDuplexChannel } from "@karst/os/node";
import { reserveLoopbackPort } from "@karst/project-service/local-process-lifecycle";
import { confirmProjectControl } from "../src/project/control-client.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";
import {
  HOME_PAGE_PATH,
  STARTER_PAGE_LINE,
  STARTER_PAGE_SOURCE,
  FILESYSTEM_CONFIRM_BASE_SOURCE,
  FILESYSTEM_CONFIRM_SOURCE,
  FILESYSTEM_CSS_SOURCE,
  FILESYSTEM_GATE_REFUSED_SOURCE,
  FILESYSTEM_INVALID_SOURCE,
  FILESYSTEM_SAVE_SOURCE,
  FILESYSTEM_SECOND_SOURCE,
  acceptedHeadOf,
  assertBrowserAuthority,
  assertCodedDiagnostic,
  assertPriorAcceptedAndServed,
  assertServedHead,
  cleanupProductVertical,
  closeService,
  fetchPromoted,
  hasServedHead,
  inspect,
  readHomePage,
  scaffoldStarter,
  startProjectService,
  waitForStatus,
  withAcceptedSourceSurface,
  withRemovalConfirmations,
  withPage,
} from "./helpers/product-vertical";

afterAll(cleanupProductVertical, 60_000);

/** Native filesystem saves admitted through the filesystem writer. */
describe("project agent product vertical: filesystem writer", { timeout: 240_000 }, () => {
  // The two confirmation cases share one service. Removal confirmations need the accepted-source
  // composition; each case owns its own module, whose base export
  // it removes, and reads its basis from the live status. The save case needs the template default, where
  // its saves are admitted without confirmation, so it starts its own service.
  let root: string;
  let service: Awaited<ReturnType<typeof startProjectService>>;
  let browser: Browser;
  const renders = (url: string, text: string) =>
    withPage(
      url,
      async (page) => {
        await expect
          .poll(() => page.locator("[data-project-application]").textContent(), { timeout: 30_000 })
          .toContain(text);
      },
      browser,
    );
  const CONFIRMED_PATH = "src/save.tsx";
  const RETURNED_PATH = "src/returned.tsx";
  // The second module renames the fixture's exports.
  const returnedModule = (source: string): string =>
    source
      .replace("function fixtureMarker(", "function returnedMarker(")
      .replace("function save(", "function saveReturned(");
  beforeAll(async () => {
    root = await withRemovalConfirmations(await withAcceptedSourceSurface(await scaffoldStarter()));
    await writeFile(join(root, CONFIRMED_PATH), FILESYSTEM_CONFIRM_BASE_SOURCE, "utf8");
    await writeFile(
      join(root, RETURNED_PATH),
      returnedModule(FILESYSTEM_CONFIRM_BASE_SOURCE),
      "utf8",
    );
    service = await startProjectService(root, await reserveLoopbackPort());
    browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  });
  afterAll(async () => {
    if (service !== undefined) await closeService(service).catch(() => undefined);
  }, 60_000);

  /**
   * Five filesystem-save phases. The refused phases restore the accepted source before the next
   * one, so every phase begins from a served, synchronized head.
   */
  it("admits CSS-only, second independent and multi-file saves, and reports invalid and gate-refused saves", async () => {
    const root = await scaffoldStarter();
    const service = await startProjectService(root, await reserveLoopbackPort());
    try {
      const starterSource = await readHomePage(root);
      const starterCss = await readFile(join(root, "src/app.css"), "utf8");
      const synchronizedAfter = (label: string) =>
        waitForStatus(
          service.project,
          label,
          (status) =>
            status.session.kind === "accepted" &&
            status.diagnostics.length === 0 &&
            hasServedHead(status, status.session.head.seq),
        );

      // Reports coded diagnostics for an invalid filesystem save and preserves the served browser.
      {
        const opening = await inspect(service.project);
        const priorSource = await readHomePage(root);
        const prior = await fetchPromoted(service.browserUrl);
        await writeFile(join(root, HOME_PAGE_PATH), FILESYSTEM_INVALID_SOURCE, "utf8");

        const invalid = await waitForStatus(
          service.project,
          "invalid filesystem save",
          (status) => status.bindingPhase === "invalid" && status.diagnostics.length > 0,
        );
        expect(invalid.bindingMode).toBe("filesystem-writer");
        expect(invalid.bindingPhase).toBe("invalid");
        assertCodedDiagnostic(invalid);
        assertPriorAcceptedAndServed(invalid, opening);
        expect(await readHomePage(root)).toBe(FILESYSTEM_INVALID_SOURCE);
        expect(await readHomePage(root)).not.toBe(priorSource);
        expect(await fetchPromoted(service.browserUrl)).toEqual(prior);

        await writeFile(join(root, HOME_PAGE_PATH), starterSource, "utf8");
        await synchronizedAfter("accepted source restored after the invalid save");
      }

      // Reports the exact gate refusal for a valid but inadmissible filesystem save.
      {
        const opening = await inspect(service.project);
        const prior = await fetchPromoted(service.browserUrl);
        await writeFile(join(root, HOME_PAGE_PATH), FILESYSTEM_GATE_REFUSED_SOURCE, "utf8");

        const refused = await waitForStatus(
          service.project,
          "gate-refused filesystem save",
          (status) =>
            status.bindingPhase === "invalid" &&
            status.diagnostics.some((diagnostic) => diagnostic.code === "KST_TYPE_ERROR"),
        );
        expect(refused.bindingMode).toBe("filesystem-writer");
        expect(refused.bindingPhase).toBe("invalid");
        assertCodedDiagnostic(refused, "KST_TYPE_ERROR");
        expect(
          refused.diagnostics.find((diagnostic) => diagnostic.code === "KST_TYPE_ERROR")?.fault,
        ).toBe("user");
        assertPriorAcceptedAndServed(refused, opening);
        expect(await readHomePage(root)).toBe(FILESYSTEM_GATE_REFUSED_SOURCE);
        expect(await fetchPromoted(service.browserUrl)).toEqual(prior);

        await writeFile(join(root, HOME_PAGE_PATH), starterSource, "utf8");
        await synchronizedAfter("accepted source restored after the gate-refused save");
      }

      // Admits one global CSS-only filesystem save and changes the browser style.
      {
        const opening = await inspect(service.project);
        const basis = acceptedHeadOf(opening);
        const beforeSource = await readHomePage(root);
        const prior = await fetchPromoted(service.browserUrl);
        await writeFile(join(root, "src/app.css"), FILESYSTEM_CSS_SOURCE, "utf8");

        const expectedSeq = basis.seq + 1;
        const live = await waitForStatus(
          service.project,
          "served global CSS-only filesystem save",
          (status) => hasServedHead(status, expectedSeq),
        );
        assertServedHead(live, expectedSeq);
        expect(await readHomePage(root)).toBe(beforeSource);
        expect(await readFile(join(root, "src/app.css"), "utf8")).toBe(FILESYSTEM_CSS_SOURCE);

        const promoted = await assertBrowserAuthority(service.browserUrl, live);
        // A CSS revision can change the interpreted record and its loader identity.
        // The source stays exact above; prove the resulting style on the rendered application.
        expect(promoted.publicationRef).not.toBe(prior.publicationRef);
        expect(promoted.css).toMatch(/main[^{}]*\{[^{}]*color:\s*red/u);
        await withPage(
          service.browserUrl,
          async (page) => {
            await expect
              .poll(
                () =>
                  page
                    .locator("[data-project-application] main")
                    .evaluate((main) => getComputedStyle(main).color),
                { timeout: 30_000 },
              )
              .toBe("rgb(255, 0, 0)");
            expect(
              await page.locator("[data-project-application] main").evaluate((main) => ({
                rootIsDocument: main.getRootNode() === document,
                projectShadow: [...document.querySelectorAll("*")].some(
                  (element) => element.shadowRoot !== null,
                ),
                hostConnected: main.isConnected,
              })),
            ).toEqual({ rootIsDocument: true, projectShadow: false, hostConnected: true });
          },
          browser,
        );

        // The multi-file phase below saves this same stylesheet, so return it to the starter.
        await writeFile(join(root, "src/app.css"), starterCss, "utf8");
        await waitForStatus(service.project, "served starter stylesheet restore", (status) =>
          hasServedHead(status, expectedSeq + 1),
        );
      }

      // Admits a second independent filesystem save after the first head is served.
      {
        const opening = await inspect(service.project);
        const basis = acceptedHeadOf(opening);
        const prior = await fetchPromoted(service.browserUrl);
        await writeFile(join(root, HOME_PAGE_PATH), FILESYSTEM_SAVE_SOURCE, "utf8");
        const first = await waitForStatus(
          service.project,
          "first independent filesystem save",
          (status) => hasServedHead(status, basis.seq + 1),
        );
        assertServedHead(first, basis.seq + 1);
        expect(await readHomePage(root)).toBe(FILESYSTEM_SAVE_SOURCE);
        const firstBrowser = await assertBrowserAuthority(service.browserUrl, first);
        await renders(service.browserUrl, "Filesystem Save");
        // The version names the entry carrier `src/app.tsx`, which a home-page save leaves unchanged.
        expect(firstBrowser.versionId).toBe(prior.versionId);
        expect(firstBrowser.publicationRef).not.toBe(prior.publicationRef);

        await writeFile(join(root, HOME_PAGE_PATH), FILESYSTEM_SECOND_SOURCE, "utf8");
        const second = await waitForStatus(
          service.project,
          "second independent filesystem save",
          (status) =>
            status.session.kind === "accepted" &&
            status.session.head.seq > basis.seq + 1 &&
            hasServedHead(status, status.session.head.seq),
        );
        const secondSeq = acceptedHeadOf(second).seq;
        assertServedHead(second, secondSeq);
        expect(secondSeq).toBeGreaterThan(basis.seq + 1);
        expect(await readHomePage(root)).toBe(FILESYSTEM_SECOND_SOURCE);
        await renders(service.browserUrl, "Filesystem Save 2");
      }

      // Converges bounded multi-file writes through complete stable candidates.
      {
        const opening = await inspect(service.project);
        const basis = acceptedHeadOf(opening);
        await writeFile(join(root, HOME_PAGE_PATH), FILESYSTEM_SAVE_SOURCE, "utf8");
        const first = await waitForStatus(
          service.project,
          "first complete candidate in bounded editor writes",
          (status) =>
            status.session.kind === "accepted" &&
            status.session.head.seq > basis.seq &&
            hasServedHead(status, status.session.head.seq),
        );
        assertServedHead(first, acceptedHeadOf(first).seq);
        expect(await readHomePage(root)).toBe(FILESYSTEM_SAVE_SOURCE);

        await writeFile(join(root, "src/app.css"), FILESYSTEM_CSS_SOURCE, "utf8");
        const final = await waitForStatus(
          service.project,
          "final complete candidate in bounded editor writes",
          (status) =>
            status.session.kind === "accepted" &&
            status.session.head.seq > acceptedHeadOf(first).seq &&
            hasServedHead(status, status.session.head.seq),
        );
        const finalSeq = acceptedHeadOf(final).seq;
        assertServedHead(final, finalSeq);
        expect(finalSeq).toBeGreaterThan(acceptedHeadOf(first).seq);
        expect(await readHomePage(root)).toBe(FILESYSTEM_SAVE_SOURCE);
        expect(await readFile(join(root, "src/app.css"), "utf8")).toBe(FILESYSTEM_CSS_SOURCE);
        const promoted = await fetchPromoted(service.browserUrl);
        await renders(service.browserUrl, "Filesystem Save");
        expect(promoted.css).toMatch(/main[^{}]*\{[^{}]*color:\s*red/u);
      }
    } finally {
      await closeService(service);
    }
  });

  it("[T9P/T9W] preserves a confirmed native save through the next independent App save", async () => {
    const savePath = join(root, CONFIRMED_PATH);
    const independentPageSource = STARTER_PAGE_SOURCE.replace(
      STARTER_PAGE_LINE,
      '  return <main class="filesystem-save">Filesystem Save</main>;',
    );
    const opening = await inspect(service.project);
    const baseline = opening;
    const basis = acceptedHeadOf(opening);
    const prior = await fetchPromoted(service.browserUrl);
    await writeFile(savePath, FILESYSTEM_CONFIRM_SOURCE("confirmation-alpha"), "utf8");

    const held = await waitForStatus(
      service.project,
      "confirmation-required filesystem save",
      (status) =>
        status.bindingPhase === "awaiting-confirmation" &&
        status.confirmation.kind === "required" &&
        status.saved.kind === "captured",
    );
    if (held.confirmation.kind !== "required")
      throw new Error("confirmation capability is missing");
    expect(held.bindingMode).toBe("filesystem-writer");
    expect(held.confirmation.patchId).not.toHaveLength(0);
    expect(held.confirmation.candidateKey.workspace.generation).toBeGreaterThanOrEqual(0);
    expect(held.confirmation.candidateKey.head).toEqual(basis);
    expect(held.session).toEqual(baseline.session);
    expect(held.application).toEqual(baseline.application);
    expect(held.promotion).toEqual(baseline.promotion);
    expect(held.delivery).toEqual(baseline.delivery);
    expect(held.diagnostics).toEqual([]);
    expect(await readFile(savePath, "utf8")).toBe(FILESYSTEM_CONFIRM_SOURCE("confirmation-alpha"));
    expect(await fetchPromoted(service.browserUrl)).toEqual(prior);

    const confirmed = await confirmProjectControl(
      service.project,
      nodeDuplexChannel,
      held.confirmation.patchId,
    );
    expect(confirmed.outcome.kind).toBe("accepted");
    expect(confirmed.status.confirmation).toEqual({ kind: "none" });
    const expectedSeq = basis.seq + 1;
    expect(confirmed.status.session).toMatchObject({
      kind: "accepted",
      head: { seq: expectedSeq },
    });
    const live = await waitForStatus(
      service.project,
      "served confirmed filesystem save",
      (status) => hasServedHead(status, expectedSeq),
    );
    assertServedHead(live, expectedSeq);
    if (confirmed.outcome.kind !== "accepted") throw new Error("confirmation was not accepted");
    expect(confirmed.outcome.acceptedHead).toEqual(acceptedHeadOf(live));
    expect(live.saved).toMatchObject({ kind: "captured" });
    expect(await readFile(savePath, "utf8")).toBe(FILESYSTEM_CONFIRM_SOURCE("confirmation-alpha"));
    const confirmedPromotion = await assertBrowserAuthority(service.browserUrl, live);
    expect(confirmedPromotion.publicationRef).not.toBe(prior.publicationRef);

    await writeFile(join(root, HOME_PAGE_PATH), independentPageSource, "utf8");
    const nextSeq = expectedSeq + 1;
    const next = await waitForStatus(
      service.project,
      "served independent App save after native confirmation",
      (status) => hasServedHead(status, nextSeq),
    );
    assertServedHead(next, nextSeq);
    expect(await readFile(savePath, "utf8")).toBe(FILESYSTEM_CONFIRM_SOURCE("confirmation-alpha"));
    expect(await readHomePage(root)).toBe(independentPageSource);
    const nextPromotion = await assertBrowserAuthority(service.browserUrl, next);
    await renders(service.browserUrl, "Filesystem Save");
    expect(nextPromotion.publicationRef).not.toBe(confirmedPromotion.publicationRef);
  });

  it("[T9W] refuses an old native confirmation after saved content returns to A", async () => {
    const savePath = join(root, RETURNED_PATH);
    const opening = await inspect(service.project);
    const baseline = opening;
    const basis = acceptedHeadOf(opening);
    const prior = await fetchPromoted(service.browserUrl);
    await writeFile(
      savePath,
      returnedModule(FILESYSTEM_CONFIRM_SOURCE("confirmation-old")),
      "utf8",
    );
    const first = await waitForStatus(
      service.project,
      "first confirmation capability",
      (status) =>
        status.bindingPhase === "awaiting-confirmation" && status.confirmation.kind === "required",
    );
    if (first.confirmation.kind !== "required")
      throw new Error("first confirmation capability is missing");
    const oldPatchId = first.confirmation.patchId;

    await writeFile(
      savePath,
      returnedModule(FILESYSTEM_CONFIRM_SOURCE("confirmation-new")),
      "utf8",
    );
    const newer = await waitForStatus(
      service.project,
      "newer confirmation capability",
      (status) =>
        status.bindingPhase === "awaiting-confirmation" &&
        status.confirmation.kind === "required" &&
        status.confirmation.patchId !== oldPatchId,
    );
    if (newer.confirmation.kind !== "required")
      throw new Error("newer confirmation capability is missing");
    const newerPatchId = newer.confirmation.patchId;
    const newerWorkspace = newer.confirmation.candidateKey.workspace;
    expect(newerPatchId).not.toBe(oldPatchId);
    expect(newer.confirmation.candidateKey.head).toEqual(basis);
    expect(newer.session).toEqual(baseline.session);
    expect(newer.diagnostics).toEqual([]);
    expect(await readFile(savePath, "utf8")).toBe(
      returnedModule(FILESYSTEM_CONFIRM_SOURCE("confirmation-new")),
    );
    expect(await fetchPromoted(service.browserUrl)).toEqual(prior);

    await writeFile(
      savePath,
      returnedModule(FILESYSTEM_CONFIRM_SOURCE("confirmation-old")),
      "utf8",
    );
    const returned = await waitForStatus(
      service.project,
      "fresh confirmation capability after saved content returns to A",
      (status) =>
        status.bindingPhase === "awaiting-confirmation" &&
        status.confirmation.kind === "required" &&
        status.confirmation.patchId !== oldPatchId &&
        status.confirmation.patchId !== newerPatchId,
    );
    if (returned.confirmation.kind !== "required")
      throw new Error("returned-A confirmation capability is missing");
    expect(returned.confirmation.candidateKey.head).toEqual(basis);
    expect(returned.confirmation.candidateKey.workspace.contentId).toBe(
      first.confirmation.candidateKey.workspace.contentId,
    );
    expect(returned.confirmation.candidateKey.workspace.contentId).not.toBe(
      newerWorkspace.contentId,
    );
    expect(returned.confirmation.candidateKey.workspace.generation).toBeGreaterThan(
      newerWorkspace.generation,
    );
    expect(returned.session).toEqual(baseline.session);
    expect(returned.diagnostics).toEqual([]);
    expect(await readFile(savePath, "utf8")).toBe(
      returnedModule(FILESYSTEM_CONFIRM_SOURCE("confirmation-old")),
    );
    expect(await fetchPromoted(service.browserUrl)).toEqual(prior);

    await expect(
      confirmProjectControl(service.project, nodeDuplexChannel, oldPatchId),
    ).rejects.toMatchObject({
      code: "KST_CONTROL_PROTOCOL_INVALID",
      repair: { params: { reason: "invalid-shape" } },
    });
    const stillCurrent = await inspect(service.project);
    expect(stillCurrent.confirmation).toEqual(returned.confirmation);

    const confirmed = await confirmProjectControl(
      service.project,
      nodeDuplexChannel,
      returned.confirmation.patchId,
    );
    expect(confirmed.outcome.kind).toBe("accepted");
    expect(confirmed.status.confirmation).toEqual({ kind: "none" });
    const expectedSeq = basis.seq + 1;
    expect(confirmed.status.session).toMatchObject({
      kind: "accepted",
      head: { seq: expectedSeq },
    });
    const live = await waitForStatus(
      service.project,
      "served fresh returned-A filesystem confirmation",
      (status) => hasServedHead(status, expectedSeq),
    );
    assertServedHead(live, expectedSeq);
    if (confirmed.outcome.kind !== "accepted") throw new Error("confirmation was not accepted");
    expect(confirmed.outcome.acceptedHead).toEqual(acceptedHeadOf(live));
    expect(live.saved).toMatchObject({ kind: "captured" });
    expect(await readFile(savePath, "utf8")).toBe(
      returnedModule(FILESYSTEM_CONFIRM_SOURCE("confirmation-old")),
    );
    const promoted = await assertBrowserAuthority(service.browserUrl, live);
    expect(promoted.publicationRef).not.toBe(prior.publicationRef);
  });
});
