// Deterministic exported zip archives, download links and coded export failures.
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  exportArchiveName,
  offerDownload,
  zipExport,
  type ZipSync,
} from "../../web/export-project.js";

/** The pinned fflate, as the page loads it from the image. */
const fflate = createRequire(new URL("../../package.json", import.meta.url))("fflate") as {
  readonly zipSync: ZipSync;
  unzipSync(data: Uint8Array): Record<string, Uint8Array>;
};

const bytes = (text: string) => new TextEncoder().encode(text);

describe("zipExport", () => {
  const files = (order: readonly string[]) =>
    new Map(order.map((path) => [path, bytes(`content of ${path}`)]));
  const paths = ["vite.config.ts", "src/App.tsx", "eject.json", "src/a/b.ts", "package.json"];

  it("gives the same bytes for the same tree in any order, entries sorted, at a fixed time", () => {
    const zipped = zipExport(files(paths), fflate.zipSync);
    expect(zipExport(files([...paths].reverse()), fflate.zipSync)).toEqual(zipped);
    const unzipped = fflate.unzipSync(zipped);
    expect(Object.keys(unzipped)).toEqual([...paths].sort());
    for (const path of paths)
      expect(new TextDecoder().decode(unzipped[path])).toBe(`content of ${path}`);
    // The first local header's DOS time and date: 00:00:00, 1980-01-01.
    expect([...zipped.subarray(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect([...zipped.subarray(10, 14)]).toEqual([0x00, 0x00, 0x21, 0x00]);
  });

  it("refuses an empty tree", () => {
    expect(() => zipExport(new Map(), fflate.zipSync)).toThrow("export tree is empty");
  });
});

describe("download", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("names the archive after the project", () => {
    expect(exportArchiveName("karstbox")).toBe("karstbox-export.zip");
    expect(() => exportArchiveName("../x")).toThrow("export name is invalid");
  });

  it("offers the bytes through an object URL and a download link", () => {
    vi.useFakeTimers();
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    const clicked: { href: string; download: string }[] = [];
    const appended: unknown[] = [];
    const link = {
      href: "",
      download: "",
      rel: "",
      hidden: false,
      removed: false,
      click() {
        clicked.push({ href: this.href, download: this.download });
      },
      remove() {
        this.removed = true;
      },
    };
    const doc = {
      createElement: () => link,
      body: { append: (node: unknown) => appended.push(node) },
    };
    offerDownload(Uint8Array.of(1, 2, 3), "karstbox-export.zip", doc as unknown as Document);
    expect(appended).toEqual([link]);
    expect(clicked).toEqual([
      { href: expect.stringMatching(/^blob:/u), download: "karstbox-export.zip" },
    ]);
    expect(link.removed).toBe(true);
    expect(revoke).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(revoke).toHaveBeenCalledWith(clicked[0]!.href);
  });
});
