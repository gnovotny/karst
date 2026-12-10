/**
 * `attachment_save`'s own checks (Agent asset writes rulings 3, 4, 9 and 10): the path, the
 * attachment's bytes against its suffix, the asset limits against the accepted set, and how the
 * handler answers each read and each save.
 */
import { describe, expect, it } from "vitest";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import { PROJECT_ASSET_LIMITS_V2 } from "@karst/nf-transform/project-asset-roster";

import {
  attachmentSaveBytesRefusalV1,
  attachmentSavePathRefusalV1,
  attachmentSaveToolV1,
  type AttachmentSaveAssetV1,
  type AttachmentSavePortsV1,
  type AttachmentSaveReadV1,
} from "../src/attachment-save.js";
import type { SourceTargetResultV1 } from "../src/source-target-contract.js";
import {
  MissingAttachmentKeyError,
  type ToolInvocationContextV1,
} from "../src/tool-invocation-context-v1.js";

const PNG = Uint8Array.from(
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
const CSV = new TextEncoder().encode("name,count\napples,3\n");

/** The reason and repair params of a KST_ATTACHMENT_SAVE_REFUSED, or undefined. */
function reasonOf(diagnostic: ReturnType<typeof attachmentSavePathRefusalV1>) {
  if (diagnostic === undefined) return undefined;
  expect(diagnostic.code).toBe("KST_ATTACHMENT_SAVE_REFUSED");
  expect(diagnostic.fault).toBe("user");
  expect(diagnostic.repair?.id).toBe("fix-attachment-save");
  return diagnostic.repair?.params;
}

describe("attachment_save path checks", () => {
  it("refuses a path outside src/ and public/, or with an empty, . or .. segment", () => {
    for (const path of [
      "../x.png",
      "public/../src/a.ts",
      "logo.png",
      ".karst/x.png",
      "/public/x.png",
      "public/",
      "public//x.png",
      "public/./x.png",
      "public\\x.png",
      "src",
      "node_modules/x.png",
    ])
      expect(reasonOf(attachmentSavePathRefusalV1(path)), path).toEqual({
        reason: "outside-roots",
      });
  });

  it("refuses a public/ file served at a URL the host owns, naming it", () => {
    expect(reasonOf(attachmentSavePathRefusalV1("public/health"))).toEqual({
      reason: "reserved-path",
      reserved: "health",
    });
    expect(reasonOf(attachmentSavePathRefusalV1("public/__karst/x.png"))).toMatchObject({
      reason: "reserved-path",
      reserved: "karst",
    });
    expect(reasonOf(attachmentSavePathRefusalV1("public/m/x.png"))).toMatchObject({
      reason: "reserved-path",
      reserved: "client-modules",
    });
    // Karst publishes its own files under /assets, so no attachment goes there.
    for (const path of ["public/assets/x.png", "public/assets/catalog.json"])
      expect(reasonOf(attachmentSavePathRefusalV1(path)), path).toEqual({
        reason: "reserved-path",
        reserved: "assets",
      });
    expect(attachmentSavePathRefusalV1("public/assets2/x.png")).toBeUndefined();
  });

  it("refuses source suffixes with a repair naming source_edit", () => {
    for (const path of ["src/app.css", "src/a.ts", "src/page.tsx", "public/x.TS"]) {
      const diagnostic = attachmentSavePathRefusalV1(path);
      expect(reasonOf(diagnostic), path).toEqual({ reason: "source-file" });
      expect(diagnostic!.message).toContain("source_edit");
    }
  });

  it("refuses a suffix outside the roster, and under src/ anything but its image and font types", () => {
    for (const path of ["public/logo.bmp", "public/notes.md", "public/data", "src/data.csv"])
      expect(reasonOf(attachmentSavePathRefusalV1(path)), path).toEqual({ reason: "suffix" });
    expect(attachmentSavePathRefusalV1("src/data.csv")!.message).toContain("under public/");
  });

  it("refuses a public/ name the host cannot serve, suggesting its lower-case form", () => {
    expect(reasonOf(attachmentSavePathRefusalV1("public/Logo.png"))).toEqual({
      reason: "public-path",
      suggestedPath: "public/logo.png",
    });
    // A lower-case name that is already another file is not suggested.
    expect(
      reasonOf(attachmentSavePathRefusalV1("public/Logo.png", new Set(["public/logo.png"]))),
    ).toEqual({ reason: "public-path" });
    expect(reasonOf(attachmentSavePathRefusalV1("public/Assets/x.png"))).toEqual({
      reason: "public-path",
    });
    expect(reasonOf(attachmentSavePathRefusalV1("public/my logo.png"))).toEqual({
      reason: "public-path",
    });
    expect(reasonOf(attachmentSavePathRefusalV1("public/_x.png"))).toEqual({
      reason: "public-path",
    });
  });

  it("admits asset paths under public/ and src/, any letter case under src/", () => {
    for (const path of [
      "public/logo.png",
      "public/data/notes.txt",
      "public/feed.csv",
      "public/icon.svg",
      "src/hero.jpg",
      "src/assets/Hero.PNG",
      "src/fonts/brand.woff2",
    ])
      expect(attachmentSavePathRefusalV1(path), path).toBeUndefined();
  });
});

describe("attachment_save bytes checks", () => {
  it("names the suffix the attachment is when its bytes do not match the path's", () => {
    const png = attachmentSaveBytesRefusalV1("a1", "public/logo.jpg", PNG, []);
    expect(reasonOf(png)).toEqual({ reason: "bytes-mismatch", expected: ".png" });
    expect(png!.message).toContain("save it as public/logo.png");
    expect(reasonOf(attachmentSaveBytesRefusalV1("a1", "src/hero.png", JPEG, []))).toEqual({
      reason: "bytes-mismatch",
      expected: ".jpg",
    });
    expect(reasonOf(attachmentSaveBytesRefusalV1("a1", "public/data.png", CSV, []))).toEqual({
      reason: "bytes-mismatch",
      expected: "text",
    });
    // A PNG is not text, and an empty file is no asset.
    expect(reasonOf(attachmentSaveBytesRefusalV1("a1", "public/notes.txt", PNG, []))).toEqual({
      reason: "bytes-mismatch",
      expected: ".png",
    });
    expect(
      reasonOf(attachmentSaveBytesRefusalV1("a1", "public/empty.txt", new Uint8Array(), [])),
    ).toEqual({ reason: "bytes-mismatch" });
    expect(attachmentSaveBytesRefusalV1("a1", "public/logo.png", PNG, [])).toBeUndefined();
    expect(attachmentSaveBytesRefusalV1("a1", "public/feed.csv", CSV, [])).toBeUndefined();
    expect(attachmentSaveBytesRefusalV1("a1", "src/hero.jpeg", JPEG, [])).toBeUndefined();
  });

  it("refuses past the per-file size, the asset count and the asset total, the replaced path not counted", () => {
    const limits = PROJECT_ASSET_LIMITS_V2;
    const huge = new Uint8Array(limits.fileBytes + 1).fill(0x61);
    expect(reasonOf(attachmentSaveBytesRefusalV1("a1", "public/big.txt", huge, []))).toEqual({
      reason: "too-large",
    });
    const asset = (index: number, byteLength = 1): AttachmentSaveAssetV1 => ({
      path: `public/a${String(index)}.txt`,
      bytes: new Uint8Array(byteLength),
    });
    const full = Array.from({ length: limits.count }, (_, index) => asset(index));
    expect(reasonOf(attachmentSaveBytesRefusalV1("a1", "public/logo.png", PNG, full))).toEqual({
      reason: "asset-count",
    });
    // Replacing one of them keeps the count.
    expect(attachmentSaveBytesRefusalV1("a1", "public/a0.txt", CSV, full)).toBeUndefined();
    const heavy = [asset(0, limits.bytes - PNG.byteLength), { ...asset(1), path: "public/a1.png" }];
    expect(reasonOf(attachmentSaveBytesRefusalV1("a1", "public/logo.png", PNG, heavy))).toEqual({
      reason: "asset-bytes",
    });
    expect(attachmentSaveBytesRefusalV1("a1", "public/a1.png", PNG, heavy)).toBeUndefined();
  });
});

describe("attachment_save handler", () => {
  const CONTEXT: ToolInvocationContextV1 = Object.freeze({
    revision: 1,
    invocationId: `ati1_b3:${"a".repeat(32)}`,
    transport: "mcp",
    attachment: Object.freeze({ revision: 1, client: "pi", key: "helm-chat" }),
  });
  const result = (status: SourceTargetResultV1["status"]) =>
    ({
      revision: 1,
      target: { kind: "project" },
      basis: { kind: "project" },
      status,
      draft: { dirty: false },
      diagnostics: [],
    }) as unknown as SourceTargetResultV1;

  function harness(input: {
    readonly read?: AttachmentSaveReadV1;
    readonly assets?: readonly AttachmentSaveAssetV1[];
    readonly status?: SourceTargetResultV1["status"];
    /** The accepted assets do not read. */
    readonly assetsThrow?: boolean;
  }) {
    const saves: Parameters<AttachmentSavePortsV1["save"]>[0][] = [];
    const reads: string[] = [];
    const call = attachmentSaveToolV1({
      read: async (id) => {
        reads.push(id);
        return input.read ?? { kind: "read", bytes: PNG };
      },
      assets: async () => {
        if (input.assetsThrow === true) throw new Error("the accepted head did not load");
        return input.assets ?? [];
      },
      save: async (request) => {
        saves.push(request);
        return result(input.status ?? "saved");
      },
    });
    return { call, saves, reads };
  }

  it("saves the attachment's bytes under the call's attachment key and invocation id", async () => {
    const { call, saves, reads } = harness({});
    const answer = await call({ attachment: "8e1d44a0c2f9", path: "public/logo.png" }, CONTEXT);
    expect(answer).toMatchObject({ status: "saved", path: "public/logo.png", diagnostics: [] });
    expect(answer).not.toHaveProperty("reload");
    expect(reads).toEqual(["8e1d44a0c2f9"]);
    expect(saves).toEqual([
      {
        attachmentKey: "helm-chat",
        invocationId: CONTEXT.invocationId,
        path: "public/logo.png",
        bytes: PNG,
      },
    ]);
  });

  it("says a page reload shows a replaced public/ file, only when other bytes were there", async () => {
    const at = (path: string, bytes: Uint8Array) => ({ path, bytes });
    const replaced = await harness({ assets: [at("public/logo.png", PNG_B)] }).call(
      { attachment: "8e1d44a0c2f9", path: "public/logo.png" },
      CONTEXT,
    );
    expect(replaced).toMatchObject({
      status: "saved",
      reload: expect.stringContaining("reloads") as string,
    });
    // A retried call whose save already landed: the same bytes are there.
    expect(
      await harness({ assets: [at("public/logo.png", PNG)] }).call(
        { attachment: "8e1d44a0c2f9", path: "public/logo.png" },
        CONTEXT,
      ),
    ).not.toHaveProperty("reload");
    // A src/ image reaches an open page through the stylesheet that names its content.
    expect(
      await harness({ assets: [at("src/hero.png", PNG_B)] }).call(
        { attachment: "8e1d44a0c2f9", path: "src/hero.png" },
        CONTEXT,
      ),
    ).not.toHaveProperty("reload");
    expect(
      await harness({ assets: [at("public/logo.png", PNG_B)], status: "unchanged" }).call(
        { attachment: "8e1d44a0c2f9", path: "public/logo.png" },
        CONTEXT,
      ),
    ).toMatchObject({ status: "unchanged" });
  });

  it("suggests no lower-case path that names another file of the accepted head", async () => {
    const taken = harness({ assets: [{ path: "public/logo.png", bytes: PNG_B }] });
    const answer = (await taken.call(
      { attachment: "8e1d44a0c2f9", path: "public/Logo.png" },
      CONTEXT,
    )) as { readonly status: string; readonly diagnostics: readonly GateDiagnostic[] };
    expect(answer.status).toBe("refused");
    expect(reasonOf(answer.diagnostics[0])).toEqual({ reason: "public-path" });
    expect(taken.reads).toEqual([]);
    expect(
      await harness({}).call({ attachment: "8e1d44a0c2f9", path: "public/Logo.png" }, CONTEXT),
    ).toMatchObject({
      diagnostics: [
        { repair: { params: { reason: "public-path", suggestedPath: "public/logo.png" } } },
      ],
    });
  });

  it("refuses a path whatever the accepted assets' read does, suggesting no path when it throws", async () => {
    const broken = harness({ assetsThrow: true });
    expect(
      await broken.call({ attachment: "8e1d44a0c2f9", path: "../x.png" }, CONTEXT),
    ).toMatchObject({
      status: "refused",
      diagnostics: [{ repair: { params: { reason: "outside-roots" } } }],
    });
    const answer = (await broken.call(
      { attachment: "8e1d44a0c2f9", path: "public/Logo.png" },
      CONTEXT,
    )) as { readonly status: string; readonly diagnostics: readonly GateDiagnostic[] };
    expect(answer.status).toBe("refused");
    expect(reasonOf(answer.diagnostics[0])).toEqual({ reason: "public-path" });
    expect(broken.reads).toEqual([]);
    expect(broken.saves).toEqual([]);
  });

  it("refuses an unread or unknown attachment and a chat with no conversation, saving nothing", async () => {
    const unknown = harness({ read: { kind: "missing" } });
    expect(
      await unknown.call({ attachment: "000000000000", path: "public/logo.png" }, CONTEXT),
    ).toMatchObject({
      status: "refused",
      diagnostics: [{ repair: { params: { reason: "unknown-attachment" } } }],
    });
    const fresh = harness({ read: { kind: "no-conversation" } });
    expect(
      await fresh.call({ attachment: "000000000000", path: "public/logo.png" }, CONTEXT),
    ).toMatchObject({
      status: "refused",
      diagnostics: [{ repair: { params: { reason: "no-conversation" } } }],
    });
    const mismatch = harness({
      read: {
        kind: "refused",
        diagnostic: {
          code: "KST_HELM_ATTACHMENT_UNREADABLE",
          fault: "user",
          message: "Attachment not read (count-mismatch): lists 2 images and holds 1",
          repair: { id: "review-attachment-read", params: { reason: "count-mismatch" } },
        },
      },
    });
    expect(
      await mismatch.call({ attachment: "000000000001", path: "public/logo.png" }, CONTEXT),
    ).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_HELM_ATTACHMENT_UNREADABLE",
          repair: { params: { reason: "count-mismatch" } },
        },
      ],
    });
    for (const one of [unknown, fresh, mismatch]) expect(one.saves).toEqual([]);
  });

  it("checks the path before reading, and the bytes before saving", async () => {
    const outside = harness({});
    expect(await outside.call({ attachment: "8e1d44a0c2f9", path: "../x.png" }, CONTEXT)).toEqual({
      revision: 1,
      status: "refused",
      path: "../x.png",
      diagnostics: [expect.objectContaining({ code: "KST_ATTACHMENT_SAVE_REFUSED" })],
    });
    expect(outside.reads).toEqual([]);
    const mismatched = harness({});
    expect(
      await mismatched.call({ attachment: "8e1d44a0c2f9", path: "public/logo.jpg" }, CONTEXT),
    ).toMatchObject({
      status: "refused",
      diagnostics: [{ repair: { params: { reason: "bytes-mismatch", expected: ".png" } } }],
    });
    expect(mismatched.saves).toEqual([]);
  });

  it("refuses other arguments, and a call without a conversation key", async () => {
    expect(
      await harness({}).call({ attachment: "8e1d44a0c2f9", path: "public/a.png", x: 1 }, CONTEXT),
    ).toMatchObject({ status: "refused", diagnostics: [{ code: "KST_PROJECT_CHANGE_INVALID" }] });
    await expect(
      harness({}).call(
        { attachment: "8e1d44a0c2f9", path: "public/a.png" },
        { ...CONTEXT, attachment: { revision: 1, client: "pi" } },
      ),
    ).rejects.toBeInstanceOf(MissingAttachmentKeyError);
  });
});
