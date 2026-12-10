import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { FileView } from "./file-view";

const meta = { title: "Catalog/Composite/FileView" } satisfies Meta;

export default meta;

// FileView reads a blob's metadata with a HEAD to the storage membrane; Storybook has none, so the
// stories answer it: a ref that starts with "0" never answers (loading), the others answer with the
// type and size below.
const original = globalThis.fetch;
const FILES: Record<string, readonly [type: string, bytes: number]> = {
  a: ["application/pdf", 1_258_291],
  b: ["text/csv", 18_432],
  c: ["application/zip", 734_003_200],
  d: ["application/octet-stream", 512],
  e: ["image/svg+xml", 1024],
};
const storage = () => {
  globalThis.fetch = (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const ref = /\/storage\/sha256-([0-9a-f])/u.exec(url)?.[1];
    if (ref === undefined) return original(input, init);
    if (ref === "0") return new Promise<Response>(() => {});
    const [type, bytes] = FILES[ref] ?? FILES.d!;
    return Promise.resolve(
      new Response(null, {
        headers: {
          "x-karst-storage-content-type": type,
          "content-length": String(bytes),
          "cache-control": "private,no-store",
        },
      }),
    );
  };
};
const blob = (digit: string, name?: string) => ({
  ref: `sha256-${digit.repeat(64)}`,
  ...(name === undefined ? {} : { name }),
});

/** Download chips: a document, a spreadsheet, an archive, and a file without a name. */
export const Ready: StoryObj<typeof meta> = {
  render: () => {
    storage();
    return (
      <div class="flex max-w-md flex-col items-start gap-3 p-6">
        <FileView value={blob("a", "Quarterly report.pdf")} />
        <FileView value={blob("b", "orders-november.csv")} />
        <FileView value={blob("c", "site-backup-2026-11-15.zip")} />
        <FileView value={blob("d")} />
      </div>
    );
  },
};

/** The metadata read has not answered: a skeleton line, after the 360 ms grace. */
export const Loading: StoryObj<typeof meta> = {
  render: () => {
    storage();
    return (
      <div class="p-6">
        <FileView value={blob("0", "pending.pdf")} />
      </div>
    );
  },
};

/** A malformed blob value fails without a request: a danger badge with the refusal code. */
export const Unavailable: StoryObj<typeof meta> = {
  render: () => (
    <div class="p-6">
      <FileView value={{ not: "a blob" }} />
    </div>
  ),
};

/** An image is a small thumbnail linked to the file; class sizes it. */
export const Image: StoryObj<typeof meta> = {
  render: () => {
    storage();
    return (
      <div class="flex items-center gap-3 p-6">
        <FileView value={blob("e", "receipt.svg")} />
        <FileView value={blob("e", "receipt.svg")} class="size-24" />
      </div>
    );
  },
};
