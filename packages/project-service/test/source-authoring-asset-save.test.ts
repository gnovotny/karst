/**
 * `saveProjectAsset`: one asset created or replaced on the accepted head as one revision, through
 * the project target's `asset-save`, on a history-sourced and a folder-sourced project.
 */
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ownProjectBrowserBootstrapV1 } from "@karst/browser-shell/project-bootstrap-protocol";
import {
  PROJECT_BROWSER_CLIENT_HEADER,
  ownProjectBrowserSnapshotV1,
} from "@karst/browser-shell/project-browser-protocol";
import type { ToolInvocationIdV1 } from "@karst/authoring-surface/tool-invocation-context-v1";
import type { RunningProjectService } from "../src/project-service.js";
import type { ProjectRuntimeState } from "../src/runtime.js";
import {
  historySourcedFixture,
  startHistorySourcedRuntime,
  submitSource,
  waitForServed,
  waitForSourceSynchronized,
  type HistorySourcedFixture,
} from "./history-sourced-fixture.js";
import { routingHarness, routingInvocation } from "./helpers/application-write-routing.js";

const PNG_A = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  ),
);
const PNG_B = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nGQAAAAASUVORK5CYII=",
    "base64",
  ),
);
const JPEG = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00);
const JPEG_B = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x01);
const CSV = new TextEncoder().encode("name,count\napples,3\n");
/** Text of `length` bytes; two of 16,000,001 and 16,000,000 take the set past its 32,000,000-byte total. */
const csvOf = (length: number) => new Uint8Array(length).fill(0x61);
const ATTACHMENT = "asset-save-conversation";
const APP_CSS = '@import "tailwindcss";\n@import "karst/catalog/theme.css";\n';
const HERO_CSS = `${APP_CSS}.hero { background-image: url("./hero.jpg"); }\n`;

let service: RunningProjectService | undefined;
let selected: HistorySourcedFixture | undefined;

afterEach(async () => {
  await service?.close();
  service = undefined;
  if (selected !== undefined) await rm(selected.root, { recursive: true, force: true });
  selected = undefined;
});

/** The coordinator's refusal of a changed retry, wrapped as every authoring operation's system fault is. */
const RETRY_CHANGED =
  /KST_PROJECT_HOST_OPERATION_FAILED: .*invocation retry changed its exact target request/;
const invocation = (digit: string) => `ati1_b3:${digit.repeat(32)}` as ToolInvocationIdV1;

async function start(fixture: HistorySourcedFixture): Promise<ProjectRuntimeState> {
  const started = await startHistorySourcedRuntime(fixture);
  service = started.service;
  return started.runtime;
}

function saver(runtime: ProjectRuntimeState) {
  const save = runtime.saveProjectAsset;
  if (save === undefined) throw new Error("runtime has no asset save");
  return (digit: string, path: string, bytes: Uint8Array, attachmentKey = ATTACHMENT) =>
    save({ attachmentKey, invocationId: invocation(digit), path, bytes });
}

function seqOf(runtime: ProjectRuntimeState): number {
  if (runtime.session.kind !== "ready") throw new Error("runtime has no accepted session");
  return runtime.session.acceptedSnapshot().head.seq;
}

/** GET `path` on the served origin: its bytes and the headers a page's request sees. */
async function served(runtime: ProjectRuntimeState, path: string) {
  const response = await fetch(new URL(path, runtime.browserUrl));
  expect(response.status, path).toBe(200);
  return {
    bytes: new Uint8Array(await response.arrayBuffer()),
    contentType: response.headers.get("content-type"),
    cacheControl: response.headers.get("cache-control"),
  };
}

/** The active release's stylesheet, as the browser shell fetches it. */
async function servedStylesheet(runtime: ProjectRuntimeState): Promise<string> {
  const html = await (await fetch(runtime.browserUrl)).text();
  const payload = /data-project-bootstrap>([^<]+)<\/script>/u.exec(html)?.[1];
  if (payload === undefined) throw new Error("browser bootstrap is absent");
  const bootstrap = ownProjectBrowserBootstrapV1(JSON.parse(payload));
  const snapshot = ownProjectBrowserSnapshotV1(
    await (
      await fetch(new URL(bootstrap.paths.snapshot, runtime.browserUrl), {
        headers: { [PROJECT_BROWSER_CLIENT_HEADER]: bootstrap.browserClientId },
      })
    ).json(),
  );
  return new TextDecoder().decode((await served(runtime, snapshot.release.stylesheet.path)).bytes);
}

describe.each([
  { mode: "history-sourced", folder: false },
  { mode: "folder-sourced", folder: true },
] as const)("asset save on a $mode project", ({ folder }) => {
  it("saves a PNG, a stylesheet's JPEG and a CSV as one revision each, served as sent", async () => {
    selected = await historySourcedFixture(
      folder ? { opening: false, nativeFilesystem: true } : { opening: true },
    );
    const fixture = selected;
    let runtime = await start(fixture);
    await waitForServed(runtime, 0);
    let save = saver(runtime);
    /** Served at `seq`, and for a folder-sourced project written to its folder. */
    const settled = async (seq: number) => {
      await waitForServed(runtime, seq);
      if (folder) await waitForSourceSynchronized(runtime, seq);
    };
    const onDisk = async (path: string) => new Uint8Array(await readFile(join(fixture.root, path)));

    // A PNG under public/ is served at the origin root as sent, never cached.
    const logo = await save("1", "public/logo.png", PNG_A);
    expect(logo, JSON.stringify(logo)).toMatchObject({ status: "saved", draft: { dirty: false } });
    expect(seqOf(runtime)).toBe(1);
    await settled(1);
    expect(await served(runtime, "/logo.png")).toEqual({
      bytes: PNG_A,
      contentType: "image/png",
      cacheControl: "no-store",
    });
    if (folder) expect(await onDisk("public/logo.png")).toEqual(PNG_A);

    // The same invocation again answers its first result and writes nothing; under other bytes or
    // another path it is not that call, and throws without writing.
    expect(await save("1", "public/logo.png", PNG_A)).toEqual(logo);
    await expect(save("1", "public/logo.png", PNG_B)).rejects.toThrow(RETRY_CHANGED);
    await expect(save("1", "public/other.png", PNG_A)).rejects.toThrow(RETRY_CHANGED);
    expect(seqOf(runtime)).toBe(1);
    // A path outside src/ and public/ is refused at the gate: capture never reads it back.
    for (const [digit, path] of [
      ["a", "logo.png"],
      ["b", ".karst/x.png"],
    ] as const)
      expect(await save(digit, path, PNG_A)).toMatchObject({
        status: "refused",
        diagnostics: [{ code: "KST_PROJECT_CHANGE_INVALID" }],
      });
    expect(seqOf(runtime)).toBe(1);
    // Equal bytes under a new invocation change nothing.
    expect(await save("2", "public/logo.png", PNG_A)).toMatchObject({ status: "unchanged" });
    expect(seqOf(runtime)).toBe(1);

    // A replacement is the next revision; the stable path serves it at once.
    expect(await save("3", "public/logo.png", PNG_B)).toMatchObject({ status: "saved" });
    await settled(2);
    expect((await served(runtime, "/logo.png")).bytes).toEqual(PNG_B);
    if (folder) expect(await onDisk("public/logo.png")).toEqual(PNG_B);

    // A JPEG under src/, reached by a stylesheet url() saved after it.
    expect(await save("4", "src/hero.jpg", JPEG)).toMatchObject({ status: "saved" });
    await settled(3);
    if (folder) expect(await onDisk("src/hero.jpg")).toEqual(JPEG);
    const styled = await submitSource(runtime, "src/app.css", HERO_CSS, `${fixture.root}:hero`);
    expect(styled.kind, JSON.stringify(styled)).toBe("accepted");
    await settled(4);
    /** The bytes behind every local url() in the served stylesheet. */
    const styleAssets = async () => {
      const stylesheet = await servedStylesheet(runtime);
      const urls = [...stylesheet.matchAll(/url\(\s*"?([^")\s]+)"?\s*\)/gu)]
        .map((match) => match[1]!)
        .filter((url) => url.startsWith("/") && !url.startsWith("//"));
      return Promise.all(urls.map(async (url) => (await served(runtime, url)).bytes));
    };
    expect(await styleAssets()).toContainEqual(JPEG);
    // Replacing it renames its content-addressed route, so the next stylesheet carries the new bytes.
    expect(await save("9", "src/hero.jpg", JPEG_B)).toMatchObject({ status: "saved" });
    await settled(5);
    const replaced = await styleAssets();
    expect(replaced).toContainEqual(JPEG_B);
    expect(replaced).not.toContainEqual(JPEG);

    // A CSV under public/, served as text.
    expect(await save("5", "public/data.csv", CSV)).toMatchObject({ status: "saved" });
    await settled(6);
    expect(await served(runtime, "/data.csv")).toMatchObject({
      bytes: CSV,
      contentType: "text/csv; charset=utf-8",
    });
    if (folder) expect(await onDisk("public/data.csv")).toEqual(CSV);

    // While this conversation's working draft holds edits, the save refuses and writes nothing.
    const snapshot =
      runtime.session.kind === "ready" ? runtime.session.acceptedSnapshot() : undefined;
    const broken = await runtime.agentComposition.surface.call(
      "apply_patch",
      {
        target: { kind: "project" },
        basis: { kind: "project", snapshot },
        patch: "*** Begin Patch\n*** Add File: src/broken.ts\n+export const = ;\n*** End Patch\n",
      },
      {
        revision: 1,
        invocationId: invocation("6"),
        transport: "mcp",
        attachment: { revision: 1, client: "other", key: ATTACHMENT },
      },
    );
    expect((broken as { structuredContent: unknown }).structuredContent).toMatchObject({
      draft: { dirty: true },
    });
    const pending = await save("7", "public/other.png", PNG_A);
    expect(pending).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_WORKING_DRAFT_PENDING",
          repair: { id: "settle-working-draft", params: { tool: "attachment_save" } },
        },
      ],
    });
    expect(seqOf(runtime)).toBe(6);
    // Another conversation's draft does not hold this one's save.
    expect(await save("8", "public/other.png", PNG_A, "other-conversation")).toMatchObject({
      status: "saved",
    });
    await settled(7);

    // A save that takes the set past its total byte limit refuses and writes nothing.
    const other = "other-conversation";
    expect(await save("c", "public/big-1.csv", csvOf(16_000_001), other)).toMatchObject({
      status: "saved",
    });
    await settled(8);
    expect(await save("d", "public/big-2.csv", csvOf(16_000_000), other)).toMatchObject({
      status: "refused",
      diagnostics: [{ code: "KST_PROJECT_CHANGE_INVALID", message: /32000000-byte limits/ }],
    });
    expect(seqOf(runtime)).toBe(8);

    // After a restart, an earlier save's invocation id is answered as before, and still throws
    // under other bytes or another path.
    await service!.close();
    service = undefined;
    runtime = await start(fixture);
    await waitForServed(runtime, 8);
    save = saver(runtime);
    expect(await save("3", "public/logo.png", PNG_B)).toMatchObject({ status: "saved" });
    await expect(save("3", "public/logo.png", PNG_A)).rejects.toThrow(RETRY_CHANGED);
    await expect(save("3", "public/other.png", PNG_B)).rejects.toThrow(RETRY_CHANGED);
    expect(seqOf(runtime)).toBe(8);
  });
});

describe("asset save in a draft-only turn", () => {
  it("refuses KST_DRAFT_TURN_WRITE_REFUSED and prepares nothing", async () => {
    const h = routingHarness();
    const refused = await h.coordinator.mutate({
      invocationId: routingInvocation(1),
      attachmentKey: "conversation",
      operation: "asset-save",
      asset: { path: "public/logo.png", bytes: PNG_A },
      draftOnly: true,
    });
    expect(refused).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_DRAFT_TURN_WRITE_REFUSED",
          repair: { id: "edit-draft-with-source-tools", params: { tool: "attachment_save" } },
        },
      ],
    });
    expect(h.save).not.toHaveBeenCalled();
  });
});
