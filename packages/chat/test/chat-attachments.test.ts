// The composer's attachment rules below the DOM (EmDash Build `test/composer-ui.test.tsx` cases,
// moved onto pure functions): the paste rule, the UTF-8 check, the text budget, fitting the slots,
// routing a file to its preparation and send's readiness. Image preparation needs a canvas:
// `chat-attachments-browser.test.ts`.
import { describe, expect, test } from "vitest";

import {
  addAttachments,
  AttachmentRefusal,
  attachmentsToSend,
  decodeTextFile,
  fileTextBudget,
  fitAttachments,
  hasTransparentPixel,
  MAX_ATTACHMENTS,
  MAX_FILE_NAME_BYTES,
  MAX_FILE_TEXT_BYTES,
  MAX_IMAGE_BASE64_CHARS,
  pastedAttachments,
  prepareAttachment,
  prepareTextFile,
  scaledSize,
  type PreparedAttachment,
  type PreparedFile,
  type PreparedImage,
} from "../src/chat-attachments";
import {
  HELM_ATTACHMENTS_MAX,
  HELM_FILE_NAME_MAX_BYTES,
  HELM_FILES_MAX_BYTES,
  HELM_IMAGE_BASE64_MAX_CHARS,
} from "../src/protocol";

const named = (name: string) => ({ name });
const bytes = (...values: number[]) => new Uint8Array(values);
const photo = (name: string): PreparedImage => ({
  kind: "image",
  name,
  image: { type: "image", mimeType: "image/jpeg", data: btoa(name) },
  width: 1,
  height: 1,
});
const textFile = (name: string, text: string): PreparedFile => ({
  kind: "file",
  file: { name, text },
  size: text.length,
  budget: fileTextBudget(text),
});

describe("the paste rule", () => {
  test("pasted files whose text is only their names attach", () => {
    const files = [named("storefront.png"), named("menu.png")];
    expect(pastedAttachments(files, "storefront.png")).toBe(files);
    expect(pastedAttachments(files, "")).toBe(files);
  });

  test("a mixed file copy attaches every file; its text lists the names", () => {
    const files = [named("storefront.png"), named("brief.pdf")];
    expect(pastedAttachments(files, "storefront.png\r\nbrief.pdf\n")).toBe(files);
  });

  test("keeps the text when the clipboard also carries a picture of it", () => {
    expect(pastedAttachments([named("image.png")], "Opening hours\tMon–Fri")).toBeUndefined();
  });

  test("keeps ordinary text paste", () => {
    expect(pastedAttachments([], "Hello")).toBeUndefined();
  });
});

describe("text files", () => {
  test("strict UTF-8 decodes, a byte order mark kept", () => {
    expect(decodeTextFile(new TextEncoder().encode("café ✓"))).toBe("café ✓");
    expect(decodeTextFile(bytes(0xef, 0xbb, 0xbf, 0x61))).toBe("﻿a");
    expect(decodeTextFile(bytes())).toBe("");
  });

  test("an invalid sequence or a NUL byte is not text", () => {
    expect(decodeTextFile(bytes(0x61, 0xc3))).toBeUndefined();
    expect(decodeTextFile(bytes(0xff, 0xfe, 0x61, 0x00))).toBeUndefined();
    expect(decodeTextFile(bytes(0x61, 0x00, 0x62))).toBeUndefined();
  });

  test("any extension that decodes is a file; one that does not refuses with its name", async () => {
    const notes = await prepareTextFile(new File(["# Notes\n"], "notes.unknownext"));
    expect(notes).toEqual({
      kind: "file",
      file: { name: "notes.unknownext", text: "# Notes\n" },
      size: 8,
      budget: 11,
    });
    await expect(prepareTextFile(new File([bytes(0x25, 0x50, 0x00)], "brief.pdf"))).rejects.toThrow(
      new AttachmentRefusal("brief.pdf is not an image or a UTF-8 text file."),
    );
  });

  test("a name is 1 to 255 UTF-8 bytes", async () => {
    await expect(prepareTextFile(new File(["x"], "é".repeat(127) + "a"))).resolves.toMatchObject({
      kind: "file",
    });
    await expect(prepareTextFile(new File(["x"], "é".repeat(128)))).rejects.toThrow(
      "A file name is limited to 255 bytes.",
    );
    await expect(prepareTextFile(new File(["x"], ""))).rejects.toThrow(AttachmentRefusal);
  });

  test("the budget counts JSON-encoded UTF-8 bytes, so escapes count", async () => {
    expect(fileTextBudget('a"b')).toBe(6);
    expect(fileTextBudget("é")).toBe(4);
    expect(fileTextBudget("\u0001")).toBe(8);
    // 80 KiB of quotes is 160 KiB as JSON: over the budget although its bytes are under it.
    const quotes = '"'.repeat(80 * 1024);
    await expect(prepareTextFile(new File([quotes], "quotes.csv"))).rejects.toThrow(
      "quotes.csv is over the 128 KiB of text a message.",
    );
    const exact = await prepareTextFile(
      new File(["a".repeat(MAX_FILE_TEXT_BYTES - 2)], "exact.txt"),
    );
    expect(exact.budget).toBe(MAX_FILE_TEXT_BYTES);
    const after = await addAttachments(() => [exact], [new File([""], "empty.txt")]);
    expect(after.notices).toEqual(["empty.txt is over the 128 KiB of text a message."]);
  });
});

describe("adding attachments", () => {
  const prepareNamed = async (file: File): Promise<PreparedAttachment> =>
    file.type.startsWith("image/") ? photo(file.name) : textFile(file.name, await file.text());

  test("fits the free slots, in the order given", async () => {
    const current = [photo("a.png"), photo("b.png")];
    const files = ["c.png", "d.md", "e.png"].map(
      (name) => new File(["x"], name, { type: name.endsWith(".png") ? "image/png" : "" }),
    );
    const result = await addAttachments(() => current, files, prepareNamed);
    expect(
      result.added.map((item) => (item.kind === "image" ? item.name : item.file.name)),
    ).toEqual(["c.png", "d.md"]);
    expect(result.notices).toEqual([`Attach up to ${MAX_ATTACHMENTS} images or files a message.`]);
    const full = await addAttachments(
      () => [...current, ...result.added],
      files.slice(2),
      prepareNamed,
    );
    expect(full.added).toEqual([]);
  });

  test("keeps order when preparations finish out of order, and reports the unreadable ones", async () => {
    const delays: Record<string, number> = { "slow.png": 20, "fast.png": 0 };
    const result = await addAttachments(
      () => [],
      ["slow.png", "broken.png", "fast.png", "odd.png"].map((name) => new File(["x"], name)),
      async (file) => {
        await new Promise((resolve) => setTimeout(resolve, delays[file.name] ?? 0));
        if (file.name === "broken.png")
          throw new AttachmentRefusal("broken.png could not be read as an image.");
        if (file.name === "odd.png") throw new Error("canvas lost");
        return photo(file.name);
      },
    );
    expect(result.added.map((item) => (item.kind === "image" ? item.name : ""))).toEqual([
      "slow.png",
      "fast.png",
    ]);
    expect(result.notices).toEqual([
      "broken.png could not be read as an image.",
      "odd.png could not be read.",
    ]);
  });

  test("a text file past the shared budget is left out and reported; later ones that fit attach", async () => {
    const half = "a".repeat(MAX_FILE_TEXT_BYTES / 2);
    const result = await addAttachments(
      () => [textFile("first.txt", half)],
      [new File([half.replaceAll("a", "b")], "second.txt"), new File(["short"], "third.txt")],
      prepareNamed,
    );
    expect(result.added.map((item) => (item.kind === "file" ? item.file.name : ""))).toEqual([
      "third.txt",
    ]);
    expect(result.notices).toEqual(["second.txt is over the 128 KiB of text a message."]);
  });

  test("a file or image with the content of one the draft or this add holds is left out, whatever its name", async () => {
    const result = await addAttachments(
      () => [textFile("notes.md", "same"), photo("a.png")],
      [
        new File(["same"], "copy.md"),
        new File(["x"], "a.png", { type: "image/png" }),
        new File(["other"], "other.md"),
      ],
      prepareNamed,
    );
    // A copy takes no slot: the third file still attaches.
    expect(result.added).toEqual([textFile("other.md", "other")]);
    expect(result.notices).toEqual(["copy.md is already attached.", "a.png is already attached."]);
    const twice = await addAttachments(
      () => [],
      [new File(["one"], "one.md"), new File(["one"], "two.md")],
      prepareNamed,
    );
    expect(twice.added).toHaveLength(1);
    expect(twice.notices).toEqual(["two.md is already attached."]);
    // A restored send's copy still fits: only adding leaves one out.
    expect(fitAttachments([photo("a.png")], [photo("a.png")]).added).toHaveLength(1);
  });

  test("a copy is judged on what the draft holds once it is prepared, and not against one that did not fit", async () => {
    let held: PreparedAttachment[] = [textFile("x.md", "x")];
    const removed = await addAttachments(
      () => held,
      [new File(["x"], "x.md")],
      async (file) => {
        const prepared = textFile(file.name, await file.text());
        held = [];
        return prepared;
      },
    );
    expect(removed).toEqual({ added: [textFile("x.md", "x")], notices: [] });
    const large = "a".repeat(80 * 1024);
    const over = await addAttachments(
      () => [textFile("held.txt", "b".repeat(80 * 1024))],
      [new File([large], "one.md"), new File([large], "two.md")],
      prepareNamed,
    );
    expect(over.added).toEqual([]);
    expect(over.notices).toEqual([
      "one.md is over the 128 KiB of text a message.",
      "two.md is over the 128 KiB of text a message.",
    ]);
  });

  test("an add tries a bounded number of files", async () => {
    const tried: string[] = [];
    const result = await addAttachments(
      () => [],
      Array.from({ length: 500 }, (_, at) => new File(["x"], `${String(at)}.bin`)),
      async (file) => {
        tried.push(file.name);
        throw new AttachmentRefusal(`${file.name} is not text.`);
      },
    );
    expect(tried).toHaveLength(16);
    expect(result.added).toEqual([]);
    expect(result.notices).toHaveLength(17);
    expect(result.notices.at(-1)).toBe(
      `Attach up to ${MAX_ATTACHMENTS} images or files a message.`,
    );
  });

  test("no files adds nothing", async () => {
    expect(await addAttachments(() => [], [], prepareNamed)).toEqual({ added: [], notices: [] });
  });
});

describe("send's readiness", () => {
  test("refuses while an add is preparing", () => {
    expect(attachmentsToSend([photo("a.png")], true)).toEqual({
      ok: false,
      message: "Wait for the attachments to finish preparing.",
    });
  });

  test("refuses a draft holding more than a message carries (a moved draft joins two lists)", () => {
    expect(attachmentsToSend(["a", "b", "c", "d", "e"].map(photo), false)).toEqual({
      ok: false,
      message: `Attach up to ${MAX_ATTACHMENTS} images or files a message.`,
    });
    const half = "a".repeat(MAX_FILE_TEXT_BYTES / 2);
    expect(
      attachmentsToSend([textFile("one.txt", half), textFile("two.txt", half)], false),
    ).toEqual({ ok: false, message: "The files are over the 128 KiB of text a message." });
  });

  test("splits a ready draft into images and files, each in order", () => {
    const draft = [photo("a.png"), textFile("n.md", "n"), photo("b.png")];
    const result = attachmentsToSend(draft, false);
    expect(result).toEqual({
      ok: true,
      value: {
        images: [photo("a.png").image, photo("b.png").image],
        files: [{ name: "n.md", text: "n" }],
      },
    });
    expect(attachmentsToSend([], false)).toEqual({ ok: true, value: { images: [], files: [] } });
  });
});

test("the browser's limits are the protocol's", () => {
  // The module carries its own copies (the browser test serves it without imports).
  expect([
    MAX_ATTACHMENTS,
    MAX_IMAGE_BASE64_CHARS,
    MAX_FILE_TEXT_BYTES,
    MAX_FILE_NAME_BYTES,
  ]).toEqual([
    HELM_ATTACHMENTS_MAX,
    HELM_IMAGE_BASE64_MAX_CHARS,
    HELM_FILES_MAX_BYTES,
    HELM_FILE_NAME_MAX_BYTES,
  ]);
  expect(MAX_FILE_TEXT_BYTES).toBe(128 * 1024);
});

describe("routing and large files", () => {
  test("a raster image type goes to the image path, SVG and any other file to the text path", async () => {
    // Node has no `createImageBitmap`: the image path refuses as an undecodable image.
    await expect(
      prepareAttachment(new File(["x"], "shot.png", { type: "image/png" })),
    ).rejects.toThrow("shot.png could not be read as an image.");
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>';
    expect(
      await prepareAttachment(new File([svg], "logo.svg", { type: "image/svg+xml" })),
    ).toMatchObject({ kind: "file", file: { name: "logo.svg", text: svg } });
    expect(
      await prepareAttachment(new File(["a,b"], "rows.csv", { type: "text/csv" })),
    ).toMatchObject({ kind: "file", file: { name: "rows.csv", text: "a,b" } });
  });

  test("a file over the budget is not read whole; its first 8 KiB tell binary from text", async () => {
    const over = (head: Uint8Array<ArrayBuffer>, name: string): File => {
      const file = new File([head, new Uint8Array(MAX_FILE_TEXT_BYTES)], name);
      // Reading the whole file would throw; only a slice of its start may be read.
      file.arrayBuffer = () => Promise.reject(new Error("read whole"));
      return file;
    };
    await expect(
      prepareTextFile(over(new Uint8Array([0x25, 0x50, 0x00]), "deck.pdf")),
    ).rejects.toThrow("deck.pdf is not an image or a UTF-8 text file.");
    await expect(
      prepareTextFile(over(new TextEncoder().encode("a".repeat(9000)), "big.log")),
    ).rejects.toThrow("big.log is over the 128 KiB of text a message.");
    // Not UTF-8 although it holds no NUL: named as no text file, not as too much text.
    await expect(
      prepareTextFile(over(new Uint8Array(9000).fill(0xff), "latin1.txt")),
    ).rejects.toThrow("latin1.txt is not an image or a UTF-8 text file.");
    // The 8 KiB cut splits a two-byte character: still text, so too large.
    await expect(
      prepareTextFile(over(new TextEncoder().encode(`a${"é".repeat(4500)}`), "accents.txt")),
    ).rejects.toThrow("accents.txt is over the 128 KiB of text a message.");
  });
});

test("a pixel under full opacity is a transparent pixel", () => {
  expect(hasTransparentPixel(new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255]))).toBe(false);
  expect(hasTransparentPixel(new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 254]))).toBe(true);
  expect(hasTransparentPixel(new Uint8ClampedArray([0, 0, 0, 0]))).toBe(true);
  expect(hasTransparentPixel(new Uint8ClampedArray([]))).toBe(false);
});

describe("fitting attachments into a draft", () => {
  test("keeps order, fills the free slots and the text budget, and names what it leaves out", () => {
    const half = "a".repeat(MAX_FILE_TEXT_BYTES / 2);
    const current = [photo("a.png"), textFile("first.txt", half)];
    const result = fitAttachments(current, [
      textFile("second.txt", half),
      photo("b.png"),
      textFile("short.txt", "s"),
      photo("c.png"),
    ]);
    expect(
      result.added.map((item) => (item.kind === "image" ? item.name : item.file.name)),
    ).toEqual(["b.png", "short.txt"]);
    expect(result.notices).toEqual([
      "second.txt is over the 128 KiB of text a message.",
      `Attach up to ${MAX_ATTACHMENTS} images or files a message.`,
    ]);
    expect(fitAttachments([], [])).toEqual({ added: [], notices: [] });
  });
});

test("scaling fits the long edge and never enlarges", () => {
  expect(scaledSize(4000, 2000)).toEqual({ width: 1568, height: 784 });
  expect(scaledSize(1000, 12000)).toEqual({ width: 131, height: 1568 });
  expect(scaledSize(800, 600)).toEqual({ width: 800, height: 600 });
  expect(scaledSize(20000, 1)).toEqual({ width: 1568, height: 1 });
});
