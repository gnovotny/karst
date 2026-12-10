import { digestAgentPromptBytes } from "@karst/authoring-surface/agent-prompt-compiler";
import {
  ownSourceTargetBasisV1,
  type SourceTargetBasisV1,
} from "@karst/authoring-surface/source-target-contract";
import { reserveLoopbackPort } from "@karst/project-service/local-process-lifecycle";
import { readStarter, startersDirectory } from "@karst/catalog/starters";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  HOME_PAGE_PATH,
  STARTER_PAGE_SOURCE,
  PATCHED_PAGE_SOURCE,
  attachPiProduct,
  attachProduct,
  assertServedAuthority,
  browserObservation,
  cleanupProductVertical,
  closeService,
  expectedSourcePromptSections,
  hasServedAuthority,
  inspect,
  readHomePage,
  scaffoldPatch,
  selectedPromptSections,
  startProjectService,
  updateFilePatch,
  waitForStatus,
} from "./helpers/product-vertical";

const target = Object.freeze({ kind: "project" as const });
const conversation = Object.freeze({ client: "other" as const, key: "standard-source-vertical" });
function basis(result: Record<string, unknown>): SourceTargetBasisV1 {
  return ownSourceTargetBasisV1(result.basis, target);
}
function saved(result: Record<string, unknown>, seq: number): SourceTargetBasisV1 {
  expect(result, JSON.stringify(result)).toMatchObject({
    revision: 1,
    target,
    status: "saved",
    basis: { kind: "project", snapshot: { head: { seq } } },
    draft: { dirty: false, invalidated: false },
    diagnostics: [],
  });
  expect(result.savedBasis).toEqual(result.basis);
  return basis(result);
}
async function served(found: Parameters<typeof inspect>[0], seq: number): Promise<void> {
  assertServedAuthority(
    await waitForStatus(found, "standard source delivery", (status) =>
      hasServedAuthority(status, seq),
    ),
    seq,
  );
}
afterAll(cleanupProductVertical, 60_000);

describe("project agent product vertical: standard source targets", { timeout: 240_000 }, () => {
  // Both cases share one Patch-configured service. The first reads the starter prompt before any
  // save; the second compares project bases within itself, so the first case's save does not matter.
  let root: string;
  let service: Awaited<ReturnType<typeof startProjectService>>;
  beforeAll(async () => {
    root = await scaffoldPatch();
    service = await startProjectService(root, await reserveLoopbackPort());
  }, 120_000);
  afterAll(async () => {
    if (service !== undefined) await closeService(service).catch(() => undefined);
  }, 60_000);

  it("delivers exact starter bytes, actual compiled prompt sections and explicit target grammar; Pi repairs and saves source", async () => {
    const attached = await attachProduct(service.project, conversation);
    try {
      const files = [
        ...attached.prompt.matchAll(/File: ("[^"]+")\n````[^\n]+\n([\s\S]*?)\n````/gu),
      ].map((match) => ({
        path: JSON.parse(match[1]!) as string,
        source: match[2]!,
      }));
      const release = [...readStarter("empty", startersDirectory()).files].sort((a, b) =>
        a.path < b.path ? -1 : 1,
      );
      expect(files.map((file) => file.path)).toEqual(release.map((file) => file.path));
      for (const [index, expected] of release.entries()) {
        expect(files[index]!.source).toBe(expected.content);
      }
      // Project facts come from the attachment; the expected compile from startup material has none.
      const sections = attached.promptSections
        .map((section) => section.id)
        .filter(
          (id) => !["project:facts", "project:styling", "project:inline-source"].includes(id),
        );
      expect(selectedPromptSections(attached, sections)).toBe(
        expectedSourcePromptSections(attached, sections),
      );
      expect(attached.promptDigest).toBe(digestAgentPromptBytes(attached.prompt));
      expect(attached.liveTools).toEqual(attached.manifestTools);
      expect(attached.liveTools).toContain("recover_write");
      // An omitted target defaults to the project.
      expect(await attached.call(10, "source_list", {})).toMatchObject({
        target: { kind: "project" },
        outcome: "listed",
        diagnostics: [],
      });
    } finally {
      await attached.close();
    }
    const pi = await attachPiProduct(service.project, "standard-source-pi");
    try {
      const observed = await pi.call(20, "source_list", { target });
      expect(observed).toMatchObject({
        target,
        outcome: "listed",
        draft: { dirty: false },
        rows: [
          { path: "src/app-config.ts" },
          { path: "src/app.css" },
          { path: "src/app.tsx" },
          { path: "src/router.ts" },
          { path: HOME_PAGE_PATH },
        ],
      });
      const before = basis(observed);
      if (before.kind !== "project") throw new Error("project observation returned another owner");
      const refused = await pi.call(21, "apply_patch", {
        target,
        basis: before,
        patch: updateFilePatch(HOME_PAGE_PATH, "missing\n", PATCHED_PAGE_SOURCE),
      });
      expect(refused).toMatchObject({
        status: "refused",
        diagnostics: [
          { code: "KST_PATCH_HUNK_MATCH_FAILED", repair: { id: "add-exact-patch-context" } },
        ],
      });
      const read = await pi.call(22, "source_read", {
        target,
        selections: [{ path: HOME_PAGE_PATH }],
      });
      expect(read).toMatchObject({
        target,
        outcome: "read",
        rows: [{ text: STARTER_PAGE_SOURCE }],
      });
      const result = await pi.call(23, "apply_patch", {
        target,
        basis: basis(read),
        patch: updateFilePatch(HOME_PAGE_PATH, STARTER_PAGE_SOURCE, PATCHED_PAGE_SOURCE),
      });
      saved(result, before.snapshot.head.seq + 1);
      await served(service.project, before.snapshot.head.seq + 1);
      expect(await readHomePage(root)).toBe(PATCHED_PAGE_SOURCE);
      expect(await browserObservation(service.browserUrl, "Patch vertical")).toMatchObject({
        text: "Patch vertical",
      });
    } finally {
      await pi.close();
    }
  });

  it("standard program creation and update keep their saved head distinct from the project basis", async () => {
    const appSource = await readHomePage(root);
    const session = await attachProduct(service.project, conversation);
    const program = Object.freeze({ kind: "program" as const, programId: "demo" });
    const path = "karst-programs/demo/Main.tsx";
    try {
      const project = await session.call(400, "source_list", { target });
      const creating = await session.call(401, "source_list", { target: program });
      expect(creating, JSON.stringify(creating)).toMatchObject({
        target: program,
        basis: { kind: "program", intent: "create", head: null },
        rows: [],
      });
      const created = await session.call(402, "apply_patch", {
        target: program,
        basis: creating.basis,
        patch:
          "*** Begin Patch\n*** Add File: karst-programs/demo/Main.tsx\n+export default function Main() { return <p>Program first</p>; }\n*** End Patch",
      });
      expect(created, JSON.stringify(created)).toMatchObject({
        target: program,
        status: "saved",
        basis: {
          kind: "program",
          intent: "update",
          head: expect.stringMatching(/^mpr1_b3:/u),
        },
        draft: { dirty: false },
      });
      expect((await session.call(403, "source_list", { target })).basis).toEqual(project.basis);
      const competing = await session.call(404, "apply_patch", {
        target: program,
        basis: creating.basis,
        patch:
          "*** Begin Patch\n*** Add File: karst-programs/demo/Main.tsx\n+export default function Main() { return <p>Overwrite</p>; }\n*** End Patch",
      });
      expect(competing).toMatchObject({
        status: "refused",
        basis: created.basis,
        diagnostics: [{ code: "KST_PROGRAM_HEAD_CONFLICT" }],
      });
      const read = await session.call(405, "source_read", {
        target: program,
        selections: [{ path }],
      });
      expect(read).toMatchObject({
        basis: created.basis,
        rows: [{ text: expect.stringContaining("Program first") }],
      });
      const outside = await session.call(406, "apply_patch", {
        target: program,
        basis: read.basis,
        patch:
          "*** Begin Patch\n*** Add File: src/escape.ts\n+export const escape = 1;\n*** End Patch",
      });
      expect(outside).toMatchObject({
        status: "refused",
        diagnostics: [{ code: "KST_PROGRAM_SOURCE_INVALID" }],
      });
      const actualSource = (read.rows as { text: string }[])[0]!.text;
      const updated = await session.call(407, "apply_patch", {
        target: program,
        basis: read.basis,
        patch: updateFilePatch(
          path,
          actualSource,
          actualSource.replace("Program first", "Program second"),
        ),
      });
      expect(updated, JSON.stringify(updated)).toMatchObject({
        status: "saved",
        target: program,
        basis: {
          kind: "program",
          intent: "update",
          head: expect.stringMatching(/^mpr1_b3:/u),
        },
      });
      expect(updated.basis).not.toEqual(created.basis);
      expect((await session.call(408, "source_list", { target })).basis).toEqual(project.basis);
      expect(await readHomePage(root)).toBe(appSource);
    } finally {
      await session.close();
    }
  });
});
