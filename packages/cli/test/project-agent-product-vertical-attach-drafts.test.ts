import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { reserveLoopbackPort } from "@karst/project-service/local-process-lifecycle";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BUG006_ACCEPTED_PAGE_SOURCE,
  BUG006_BADGES_SOURCE,
  BUG006_CANDIDATE_PATCH,
  BUG006_FAULTY_PAGE_SOURCE,
  BUG006_LABELS_SOURCE,
  BUG006_ONE_LINE_REPAIR,
  STARTER_APP_CSS,
  HOME_PAGE_PATH,
  STARTER_PAGE_SOURCE,
  attachClaudeProduct,
  attachPiProduct,
  attachProduct,
  cleanupProductVertical,
  closeService,
  fetchPromoted,
  inspect,
  readHomePage,
  scaffoldStarter,
  servedSource,
  sourceBasis,
  startProjectService,
  updateFilePatch,
} from "./helpers/product-vertical";

const target = Object.freeze({ kind: "project" as const });
const A = Object.freeze({ client: "other" as const, key: "standard-draft-a" });
const B = Object.freeze({ client: "other" as const, key: "standard-draft-b" });
afterAll(cleanupProductVertical, 60_000);

async function noDraftOnDisk(root: string): Promise<void> {
  expect(await readHomePage(root)).toBe(STARTER_PAGE_SOURCE);
  await expect(readFile(join(root, "src/labels.ts"), "utf8")).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(readFile(join(root, "src/badges.ts"), "utf8")).rejects.toMatchObject({
    code: "ENOENT",
  });
}
async function wholeChange(root: string): Promise<void> {
  expect(await readHomePage(root)).toBe(BUG006_ACCEPTED_PAGE_SOURCE);
  expect(await readFile(join(root, "src/labels.ts"), "utf8")).toBe(BUG006_LABELS_SOURCE);
  expect(await readFile(join(root, "src/badges.ts"), "utf8")).toBe(BUG006_BADGES_SOURCE);
}

describe("project agent product vertical: attach and standard drafts", { timeout: 240_000 }, () => {
  describe("standard drafts on one service", () => {
    // These cases share one default-configuration service: each works through its own
    // conversations, and the restart case runs last because it replaces the service.
    const drafts = {} as {
      root: string;
      port: number;
      service: Awaited<ReturnType<typeof startProjectService>>;
    };
    beforeAll(async () => {
      drafts.root = await scaffoldStarter();
      drafts.port = await reserveLoopbackPort();
      drafts.service = await startProjectService(drafts.root, drafts.port);
    }, 120_000);
    afterAll(async () => {
      if (drafts.service !== undefined) await closeService(drafts.service).catch(() => undefined);
    }, 60_000);

    it("keeps conversation drafts isolated, refuses a moved basis, and discards only that draft", async () => {
      const { root, service } = drafts;
      const session = await attachProduct(service.project, A);
      try {
        const initial = await session.call(300, "source_list", { target });
        const basis = sourceBasis(initial, target);
        if (basis.kind !== "project") throw new Error("expected project");
        expect(
          await session.call(301, "apply_patch", { target, basis, patch: BUG006_CANDIDATE_PATCH }),
        ).toMatchObject({ status: "drafted", draft: { dirty: true } });
        const other = await session.callAs(B, 302, "source_read", {
          target,
          selections: [{ path: HOME_PAGE_PATH }],
        });
        expect(other).toMatchObject({
          draft: { dirty: false },
          rows: [{ text: STARTER_PAGE_SOURCE }],
        });
        const moved = await session.callAs(B, 303, "apply_patch", {
          target,
          basis: sourceBasis(other, target),
          patch: updateFilePatch(
            "src/app.css",
            STARTER_APP_CSS,
            STARTER_APP_CSS + "\n/* competing save */\n",
          ),
        });
        await servedSource(service.project, moved, basis.snapshot.head.seq + 1);
        const stale = await session.call(304, "apply_patch", {
          target,
          basis,
          patch: BUG006_ONE_LINE_REPAIR,
        });
        expect(stale).toMatchObject({
          status: "refused",
          basis: moved.basis,
          draft: { dirty: true, invalidated: true },
          diagnostics: [{ code: "KST_SOURCE_TARGET_STALE" }],
        });
        const old = await session.call(305, "source_read", {
          target,
          selections: [{ path: HOME_PAGE_PATH }],
        });
        expect(old).toMatchObject({
          basis: moved.basis,
          draftBasis: basis,
          draft: { dirty: true, invalidated: true },
          rows: [{ text: BUG006_FAULTY_PAGE_SOURCE }],
        });
        expect(
          await session.call(306, "discard_draft", { target, basis: sourceBasis(old, target) }),
        ).toMatchObject({
          status: "discarded",
          basis: moved.basis,
          draft: { dirty: false, invalidated: false },
        });
        const clean = await session.call(307, "source_read", {
          target,
          selections: [{ path: HOME_PAGE_PATH }],
        });
        expect(clean).toMatchObject({
          draft: { dirty: false },
          rows: [{ text: STARTER_PAGE_SOURCE }],
        });
        await noDraftOnDisk(root);
        expect((await inspect(service.project)).session).toMatchObject({
          head: { seq: basis.snapshot.head.seq + 1 },
        });
      } finally {
        await session.close();
      }
    });

    it("Pi new/resume and Claude clear/resume resolve their actual separate drafts", async () => {
      const { root, service } = drafts;
      for (const kind of ["pi", "claude"] as const) {
        const client =
          kind === "pi"
            ? { kind: "pi" as const, session: await attachPiProduct(service.project, "first-pi") }
            : { kind: "claude" as const, session: await attachClaudeProduct(service.project) };
        const session = client.session;
        try {
          if (client.kind === "claude") {
            const keyless = await session.call(400, "source_read", {
              target,
              selections: [{ path: HOME_PAGE_PATH }],
            });
            expect(keyless).toMatchObject({
              outcome: "refused",
              diagnostics: [{ code: "KST_CONVERSATION_KEY_MISSING" }],
            });
            await client.session.startSession("first-claude", "startup");
          }
          const initial = await session.call(401, "source_list", { target });
          expect(
            await session.call(402, "apply_patch", {
              target,
              basis: sourceBasis(initial, target),
              patch: BUG006_CANDIDATE_PATCH,
            }),
          ).toMatchObject({ status: "drafted", draft: { dirty: true } });
          if (client.kind === "pi") await client.session.startSession("second-pi", "new");
          else await client.session.startSession("second-claude", "clear");
          const clean = await session.call(403, "source_read", {
            target,
            selections: [{ path: HOME_PAGE_PATH }],
          });
          expect(clean).toMatchObject({
            draft: { dirty: false },
            rows: [{ text: STARTER_PAGE_SOURCE }],
          });
          await session.startSession(kind === "pi" ? "first-pi" : "first-claude", "resume");
          const pending = await session.call(404, "source_read", {
            target,
            selections: [{ path: HOME_PAGE_PATH }],
          });
          expect(pending).toMatchObject({
            draft: { dirty: true },
            rows: [{ text: BUG006_FAULTY_PAGE_SOURCE }],
          });
          expect(
            await session.call(405, "discard_draft", {
              target,
              basis: sourceBasis(pending, target),
            }),
          ).toMatchObject({ status: "discarded", draft: { dirty: false } });
        } finally {
          await session.close();
        }
      }
      await noDraftOnDisk(root);
    });

    it("retains a complete refused draft across restart and repairs it atomically", async () => {
      // Restarts the shared service, so it runs last.
      const { root } = drafts;
      const first = drafts.service;
      const session = await attachProduct(first.project, A);
      let seq: number;
      try {
        const observed = await session.call(200, "source_list", { target });
        const basis = sourceBasis(observed, target);
        if (basis.kind !== "project") throw new Error("expected project");
        seq = basis.snapshot.head.seq + 1;
        const publication = await fetchPromoted(first.browserUrl);
        const refused = await session.call(201, "apply_patch", {
          target,
          basis,
          patch: BUG006_CANDIDATE_PATCH,
        });
        expect(refused, JSON.stringify(refused)).toMatchObject({
          status: "drafted",
          target,
          basis,
          draft: { dirty: true, invalidated: false },
          diagnostics: [{ code: "KST_TYPE_ERROR" }],
        });
        await noDraftOnDisk(root);
        expect(await fetchPromoted(first.browserUrl)).toEqual(publication);
      } finally {
        await session.close();
        await closeService(first);
      }
      const restarted = (drafts.service = await startProjectService(root, drafts.port));
      const resumed = await attachProduct(restarted.project, A);
      try {
        const read = await resumed.call(202, "source_read", {
          target,
          selections: [{ path: HOME_PAGE_PATH }],
        });
        expect(read).toMatchObject({
          draft: { dirty: true, invalidated: false },
          rows: [{ text: BUG006_FAULTY_PAGE_SOURCE }],
        });
        const accepted = await resumed.call(203, "apply_patch", {
          target,
          basis: sourceBasis(read, target),
          patch: BUG006_ONE_LINE_REPAIR,
        });
        await servedSource(restarted.project, accepted, seq);
        await wholeChange(root);
      } finally {
        await resumed.close();
      }
    });
  });
});
