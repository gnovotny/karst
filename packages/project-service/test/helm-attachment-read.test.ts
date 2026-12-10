// Reading a conversation's attachments back from Pi's session file, written and branched by Pi's
// own SessionManager: an image by its user message's timestamp and content index, an image or a
// file by attachment id, in a stored conversation and in a fork of it.
import { randomBytes } from "node:crypto";
import { appendFile, copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { SessionManager } from "@earendil-works/pi-coding-agent";
import { appendAttachmentsBlock, attachmentsBlock } from "@karst/chat/attachments-block";
import { afterEach, describe, expect, it } from "vitest";

import {
  conversationSessionFile,
  readSessionAttachment,
  sessionAttachmentFiles,
} from "../src/helm-attachment-read.js";

const ROOT = "/project";
const T = 1764240000123;
const IMAGE_A = "8e1d44a0c2f9";
const IMAGE_B = "0a1b2c3d4e5f";
const FILE = "111111111111";
const NOTES = { id: FILE, name: "notes.md", text: "# Notes\n</karst-attachments>\nend é\n" };
const png = () =>
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    randomBytes(48),
  ]).toString("base64");

let directory: string;
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

const image = (data: string) => ({ type: "image" as const, mimeType: "image/png", data });
const assistant = (text: string) => ({
  role: "assistant" as const,
  content: [{ type: "text" as const, text }],
  api: "openai-responses",
  provider: "scripted",
  model: "scripted",
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: "stop" as const,
  timestamp: T + 1,
});

/**
 * A stored chat as Helm writes it: the files' entry, then a user message listing two images and
 * the file, then a reply, then a second exchange.
 */
async function storedChat() {
  directory = await mkdtemp(join(tmpdir(), "karst-attachment-read-"));
  const manager = SessionManager.create(ROOT, directory);
  const images = [png(), png()];
  manager.appendCustomEntry("karst-attachments", { files: [NOTES] });
  const listing = {
    images: [
      { id: IMAGE_A, mimeType: "image/png" },
      { id: IMAGE_B, mimeType: "image/png" },
    ],
    files: [{ id: FILE, name: NOTES.name, bytes: Buffer.byteLength(NOTES.text) }],
  };
  manager.appendMessage({
    role: "user",
    content: [
      { type: "text", text: appendAttachmentsBlock("compare these", attachmentsBlock(listing)) },
      ...images.map(image),
    ],
    timestamp: T,
  });
  manager.appendMessage(assistant("Seen."));
  const second = manager.appendMessage({
    role: "user",
    content: [{ type: "text", text: "and now?" }],
    timestamp: T + 2,
  });
  manager.appendMessage(assistant("Done."));
  return { manager, id: manager.getSessionId(), path: manager.getSessionFile()!, images, second };
}

describe("an image by its user message's timestamp and content index", () => {
  it("reads a stored conversation's image as sent, found by a directory listing and its header", async () => {
    const chat = await storedChat();
    const path = await conversationSessionFile(directory, chat.id);
    expect(path).toBe(chat.path);
    for (const [index, data] of chat.images.entries())
      expect(
        await readSessionAttachment(chat.path, { kind: "image", timestamp: T, index: index + 1 }),
      ).toEqual({ kind: "image", mimeType: "image/png", data });
    // A text block, an index past the content and a timestamp no user message has.
    for (const query of [
      { kind: "image", timestamp: T, index: 0 },
      { kind: "image", timestamp: T, index: 3 },
      { kind: "image", timestamp: T + 1, index: 1 },
      { kind: "image", timestamp: 176424000012, index: 1 },
    ] as const)
      expect(await readSessionAttachment(chat.path, query), JSON.stringify(query)).toEqual({
        kind: "missing",
      });
  });

  it("a fork's session file still holds the parent's earlier images and files", async () => {
    const chat = await storedChat();
    // Helm forks at a user message: Pi branches to that message's parent.
    const forkPath = chat.manager.createBranchedSession(
      chat.manager.getEntry(chat.second)!.parentId!,
    )!;
    const forkId = chat.manager.getSessionId();
    expect(forkId).not.toBe(chat.id);
    // Pi writes a branch without a new reply on its next append; Helm writes it at once.
    await writeFile(
      forkPath,
      `${[chat.manager.getHeader(), ...chat.manager.getEntries()].map((entry) => JSON.stringify(entry)).join("\n")}\n`,
    );
    expect(await conversationSessionFile(directory, forkId)).toBe(forkPath);
    expect(
      await readSessionAttachment(forkPath, { kind: "image", timestamp: T, index: 2 }),
    ).toEqual({ kind: "image", mimeType: "image/png", data: chat.images[1] });
    expect(await readSessionAttachment(forkPath, { kind: "id", id: FILE })).toEqual({
      kind: "file",
      ...NOTES,
    });
    expect(await sessionAttachmentFiles(forkPath)).toEqual([{ kind: "file", ...NOTES }]);
  });

  it("answers missing when two user messages share the timestamp with different images there, and reads equal ones", async () => {
    directory = await mkdtemp(join(tmpdir(), "karst-attachment-read-"));
    const manager = SessionManager.create(ROOT, directory);
    const [one, two] = [png(), png()];
    for (const data of [one!, two!]) {
      manager.appendMessage({
        role: "user",
        content: [{ type: "text", text: "steer" }, image(data)],
        timestamp: T,
      });
    }
    manager.appendMessage(assistant("ok"));
    const path = manager.getSessionFile()!;
    expect(await readSessionAttachment(path, { kind: "image", timestamp: T, index: 1 })).toEqual({
      kind: "missing",
    });
    const twice = await mkdtemp(join(tmpdir(), "karst-attachment-read-"));
    try {
      const again = SessionManager.create(ROOT, twice);
      for (let n = 0; n < 2; n += 1)
        again.appendMessage({
          role: "user",
          content: [{ type: "text", text: "same" }, image(one!)],
          timestamp: T,
        });
      again.appendMessage(assistant("ok"));
      expect(
        await readSessionAttachment(again.getSessionFile()!, {
          kind: "image",
          timestamp: T,
          index: 1,
        }),
      ).toEqual({ kind: "image", mimeType: "image/png", data: one });
    } finally {
      await rm(twice, { recursive: true, force: true });
    }
  });

  it("never reads a tool result's or an assistant's image sharing the timestamp", async () => {
    directory = await mkdtemp(join(tmpdir(), "karst-attachment-read-"));
    const manager = SessionManager.create(ROOT, directory);
    manager.appendMessage({
      role: "user",
      content: [{ type: "text", text: "shot" }],
      timestamp: T,
    });
    manager.appendMessage(assistant("taking one"));
    manager.appendMessage({
      role: "toolResult",
      toolCallId: "call_1",
      toolName: "screenshot",
      content: [{ type: "text", text: "here" }, image(png())],
      isError: false,
      timestamp: T,
    });
    manager.appendMessage(assistant("done"));
    expect(
      await readSessionAttachment(manager.getSessionFile()!, {
        kind: "image",
        timestamp: T,
        index: 1,
      }),
    ).toEqual({ kind: "missing" });
  });
});

describe("an attachment by id", () => {
  it("reads a listed image by its place among the message's images, and a file from its entry", async () => {
    const chat = await storedChat();
    expect(await readSessionAttachment(chat.path, { kind: "id", id: IMAGE_B })).toEqual({
      kind: "image",
      mimeType: "image/png",
      data: chat.images[1],
    });
    expect(await readSessionAttachment(chat.path, { kind: "id", id: FILE })).toEqual({
      kind: "file",
      ...NOTES,
    });
    for (const id of ["222222222222", "../notes.md", ""])
      expect(await readSessionAttachment(chat.path, { kind: "id", id }), id).toEqual({
        kind: "missing",
      });
  });

  it("reads only files for a file query: an image id names nothing there", async () => {
    const chat = await storedChat();
    expect(await readSessionAttachment(chat.path, { kind: "file", id: FILE })).toEqual({
      kind: "file",
      ...NOTES,
    });
    for (const id of [IMAGE_A, IMAGE_B])
      expect(await readSessionAttachment(chat.path, { kind: "file", id }), id).toEqual({
        kind: "missing",
      });
  });

  it("refuses an image id, coded, when Pi dropped one of its message's images", async () => {
    directory = await mkdtemp(join(tmpdir(), "karst-attachment-read-"));
    const manager = SessionManager.create(ROOT, directory);
    const listing = {
      images: [
        { id: IMAGE_A, mimeType: "image/png" },
        { id: IMAGE_B, mimeType: "image/png" },
      ],
      files: [],
    };
    manager.appendMessage({
      role: "user",
      content: [
        {
          type: "text",
          text: `${appendAttachmentsBlock("two", attachmentsBlock(listing))}\n\n[Image omitted: could not decode]`,
        },
        image(png()),
      ],
      timestamp: T,
    });
    manager.appendMessage(assistant("one arrived"));
    for (const id of [IMAGE_A, IMAGE_B])
      expect(
        await readSessionAttachment(manager.getSessionFile()!, { kind: "id", id }),
      ).toMatchObject({
        kind: "refused",
        diagnostic: {
          code: "KST_HELM_ATTACHMENT_UNREADABLE",
          repair: { id: "review-attachment-read", params: { reason: "count-mismatch" } },
        },
      });
    // The file route never reads the message, so its count does not matter there.
    for (const id of [IMAGE_A, IMAGE_B])
      expect(await readSessionAttachment(manager.getSessionFile()!, { kind: "file", id })).toEqual({
        kind: "missing",
      });
  });

  it("lists every kept file once, and skips a line Pi is still appending", async () => {
    const chat = await storedChat();
    await appendFile(
      chat.path,
      '{"type":"custom","customType":"karst-attachments","data":{"files":[{"id',
    );
    expect(await sessionAttachmentFiles(chat.path)).toEqual([{ kind: "file", ...NOTES }]);
    expect(await readSessionAttachment(chat.path, { kind: "id", id: FILE })).toMatchObject({
      kind: "file",
    });
  });
});

describe("the session file of a conversation id", () => {
  it("is undefined before Pi writes one, and refuses two files carrying the id", async () => {
    const chat = await storedChat();
    expect(await conversationSessionFile(join(directory, "absent"), chat.id)).toBeUndefined();
    expect(await conversationSessionFile(directory, "6f9619ff-8b86-4011-b42d-00c04fc964ff")).toBe(
      undefined,
    );
    // A file whose name ends with the id but whose header names another is not it.
    const header = JSON.parse((await readFile(chat.path, "utf8")).split("\n")[0]!) as object;
    await writeFile(
      join(directory, `2026-01-01T00-00-00-000Z_${chat.id}x.jsonl`),
      `${JSON.stringify(header)}\n`,
    );
    await writeFile(
      join(directory, `2026-01-01T00-00-00-000Z_other_${chat.id}.jsonl`),
      `${JSON.stringify({ ...header, id: "other" })}\n`,
    );
    expect(await conversationSessionFile(directory, chat.id)).toBe(chat.path);
    await copyFile(chat.path, join(directory, `2026-01-01T00-00-00-000Z_${chat.id}.jsonl`));
    expect(basename(chat.path)).not.toBe(`2026-01-01T00-00-00-000Z_${chat.id}.jsonl`);
    expect(await conversationSessionFile(directory, chat.id)).toMatchObject({
      code: "KST_HELM_ATTACHMENT_UNREADABLE",
      repair: { params: { reason: "duplicate-session" } },
    });
  });

  it("answers missing and no files for a file not written yet", async () => {
    directory = await mkdtemp(join(tmpdir(), "karst-attachment-read-"));
    const path = join(directory, "absent.jsonl");
    expect(await readSessionAttachment(path, { kind: "id", id: FILE })).toEqual({
      kind: "missing",
    });
    expect(await sessionAttachmentFiles(path)).toEqual([]);
  });
});
