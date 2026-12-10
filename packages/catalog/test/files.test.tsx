// @vitest-environment jsdom
import type { JSX } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { actionDepth } from "solid-js/internal";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import { FileView } from "../src/solid/composite/file-view";
import { ConfirmedUpload } from "../src/solid/composite/confirmed-upload";
import { DataTable } from "../src/solid/composite/data-table";
import { RecordCards } from "../src/solid/composite/record-cards";
import { DetailList } from "../src/solid/composite/detail-list";
import { recordText } from "../src/solid/composite/record-values";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

const REF = `sha256-${"a".repeat(64)}`;
const blob = { ref: REF, name: "photo.png" };
const mounted: Array<{ dispose: () => void }> = [];
let restoreDom: (() => void) | undefined;
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
afterEach(() => {
  while (mounted.length) mounted.pop()!.dispose();
  vi.unstubAllGlobals();
});
async function render(fn: () => JSX.Element): Promise<HTMLElement> {
  const m = mount(fn);
  mounted.push(m);
  await settle();
  return m.host;
}
async function settle(): Promise<void> {
  flush();
  await tick();
  flush();
}
function metadata(type = "image/png"): Response {
  return new Response(null, {
    headers: {
      "x-karst-storage-content-type": type,
      "content-length": "42",
      "cache-control": "private,no-store",
    },
  });
}
function button(text: string): HTMLButtonElement {
  const matches = [...document.body.querySelectorAll<HTMLButtonElement>("button")].filter(
    (item) => item.textContent?.trim() === text,
  );
  expect(matches).toHaveLength(1);
  return matches[0]!;
}
const dialog = (): HTMLElement | null => document.body.querySelector('[role="alertdialog"]');
async function click(text: string): Promise<void> {
  button(text).click();
  await settle();
}
async function chooseFile(): Promise<void> {
  // The storage runtime deliberately streams files. Supply a browser-like stream on the jsdom File.
  const file = new File(["image bytes"], "写真.png", { type: "image/png" });
  Object.defineProperty(file, "stream", {
    value: () =>
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("image bytes"));
          controller.close();
        },
      }),
  });
  const input = dialog()!.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await settle();
}

describe("FileView and record blob rendering", () => {
  test.each(["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml"])(
    "previews %s after one HEAD",
    async (type) => {
      const fetcher = vi.fn(async () => metadata(type));
      vi.stubGlobal("fetch", fetcher);
      const host = await render(() => <FileView value={blob} alt="Product photo" />);
      await waitUntil(() => host.querySelector("img") !== null);
      expect(host.querySelector("img")?.getAttribute("src")).toBe(`/storage/${REF}`);
      expect(host.querySelector("img")?.alt).toBe("Product photo");
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(fetcher.mock.calls[0]).toMatchObject([`/storage/${REF}`, { method: "HEAD" }]);
    },
  );
  test("an image is a sized thumbnail linked to the stored file; a PDF is a download link", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => metadata("image/png")),
    );
    const host = await render(() => <FileView value={blob} />);
    await waitUntil(() => host.querySelector("img") !== null);
    const link = host.querySelector("a")!;
    expect(link.getAttribute("href")).toBe(`/storage/${REF}`);
    expect(link.target).toBe("_blank");
    expect(link.rel).toBe("noopener");
    expect(link.getAttribute("aria-label")).toBe("Open photo.png");
    expect(link.querySelector("img")?.className).toContain("size-10");
    expect(link.hasAttribute("download")).toBe(false);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => metadata("application/pdf")),
    );
    const pdf = await render(() => <FileView value={{ ref: REF, name: "r.pdf" }} />);
    await waitUntil(() => pdf.querySelector("a") !== null);
    expect(pdf.querySelector("img")).toBeNull();
    expect(pdf.querySelector("a")?.download).toBe("r.pdf");
  });
  test("class sizes an image thumbnail but not the download chip", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => metadata("application/pdf")),
    );
    const host = await render(() => (
      <FileView value={{ ref: REF, name: "r.pdf" }} class="size-24" />
    ));
    await waitUntil(() => host.querySelector("a") !== null);
    const chip = host.querySelector("a")!;
    expect(chip.classList.contains("h-8")).toBe(true);
    expect(chip.classList.contains("size-24")).toBe(false);
  });
  test("renders document name and size or the unnamed download label", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => metadata("application/pdf")),
    );
    const [value, setValue] = createSignal<{ ref: string; name?: string }>({
      ref: REF,
      name: "report.pdf",
    });
    const host = await render(() => <FileView value={value()} />);
    await waitUntil(() => host.querySelector("a") !== null);
    expect(host.textContent).toBe("report.pdf, 42 B");
    expect(host.querySelector("a")?.download).toBe("report.pdf");
    setValue({ ref: REF });
    await settle();
    await waitUntil(() => host.textContent === "Download file, 42 B");
  });
  test("shows the size in binary units", async () => {
    const sizes = [
      ["0", "0 B"],
      ["1023", "1023 B"],
      ["1536", "2 KB"],
      ["1258291", "1.2 MB"],
      ["5368709120", "5.0 GB"],
    ] as const;
    for (const [length, text] of sizes) {
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response(null, {
              headers: {
                "x-karst-storage-content-type": "application/pdf",
                "content-length": length,
                "cache-control": "private,no-store",
              },
            }),
        ),
      );
      const host = await render(() => <FileView value={{ ref: REF, name: "a.pdf" }} />);
      await waitUntil(() => host.querySelector("a") !== null);
      expect(host.textContent).toBe(`a.pdf, ${text}`);
    }
  });
  test("shows a busy skeleton line while the metadata read is pending", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => {})),
    );
    const host = await render(() => <FileView value={blob} />);
    const line = host.querySelector('[aria-busy="true"]');
    expect(line?.getAttribute("aria-label")).toBe("Loading file");
    // The grace fade is on a wrapper: the skeleton's own pulse would replace it.
    expect(line!.classList.contains("animate-loading-in")).toBe(false);
    expect(line!.parentElement!.classList.contains("animate-loading-in")).toBe(true);
    expect(host.querySelector("a, img")).toBeNull();
  });
  test("shows the membrane refusal code for a blob-shaped JSON look-alike", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            ok: false,
            code: "KST_STORAGE_ACCESS_DENIED",
            fault: "user",
            reason: "not-found",
            message: "Not found",
            repair: { id: "correct-storage-request" },
          },
          { status: 404 },
        ),
      ),
    );
    const host = await render(() => (
      <DetailList record={{ photo: blob, json: { ...blob, note: "ordinary JSON" } }} />
    ));
    await waitUntil(
      () => host.textContent?.includes("File unavailable (KST_STORAGE_ACCESS_DENIED)") === true,
    );
    expect(host.textContent).toContain(JSON.stringify({ ...blob, note: "ordinary JSON" }));
  });
  test("null renders nothing; malformed values visibly refuse without a request", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const [value, setValue] = createSignal<{ ref: string } | null>(null);
    const host = await render(() => <FileView value={value()} />);
    expect(host.textContent).toBe("");
    setValue({ ref: "invalid" });
    await settle();
    expect(host.textContent).toBe("File unavailable (KST_STORAGE_METADATA_PROTOCOL_FAILED)");
    expect(fetcher).not.toHaveBeenCalled();
  });
  test("table cells and card title/description show files; text rules use names", async () => {
    const fetcher = vi.fn(async () => metadata());
    vi.stubGlobal("fetch", fetcher);
    const rows = [{ id: "a", title: blob, detail: blob }];
    const host = await render(() => (
      <>
        <DataTable data={rows} columns={[{ key: "title", header: "Photo" }]} searchable />
        <RecordCards
          data={rows}
          getRowId={(row) => row.id}
          titleKey="title"
          descriptionKey="detail"
        />
      </>
    ));
    await waitUntil(() => host.querySelectorAll("img").length === 3);
    expect(recordText(blob)).toBe("photo.png");
    expect(recordText({ ref: REF })).toBe("File");
    const input = host.querySelector<HTMLInputElement>('input[placeholder="Search"]')!;
    input.value = "photo.png";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await settle();
    expect(host.querySelector("tbody")?.textContent).not.toContain("No results");
    input.value = "missing";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await settle();
    await waitUntil(
      () => host.querySelector("tbody")?.textContent?.includes("No matches.") === true,
    );
  });
  test("a superseded metadata response cannot show the previous file", async () => {
    let complete!: (value: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            complete = resolve;
          }),
      ),
    );
    const [value, setValue] = createSignal<typeof blob | null>(blob);
    const host = await render(() => <FileView value={value()} />);
    setValue(null);
    await settle();
    complete(metadata());
    await settle();
    expect(host.querySelector("img")).toBeNull();
  });
  test("replaces a visible image with a different file and then a refusal", async () => {
    const second = { ref: `sha256-${"b".repeat(64)}`, name: "report.pdf" };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => (url.endsWith(REF) ? metadata() : metadata("application/pdf"))),
    );
    const [value, setValue] = createSignal<{ ref: string; name: string }>(blob);
    const host = await render(() => <FileView value={value()} />);
    await waitUntil(() => host.querySelector("img") !== null);
    setValue(second);
    await settle();
    await waitUntil(() => host.querySelector("a") !== null);
    expect(host.querySelector("img")).toBeNull();
    expect(host.querySelector("a")?.getAttribute("href")).toBe(`/storage/${second.ref}`);
    setValue({ ref: "invalid", name: "bad" });
    await settle();
    expect(host.querySelector("a")).toBeNull();
    expect(host.textContent).toBe("File unavailable (KST_STORAGE_METADATA_PROTOCOL_FAILED)");
  });
});

describe("ConfirmedUpload", () => {
  test.each(["grant", "upload"])(
    "a %s refusal shows a plain failure, no code, and never attaches",
    async (phase) => {
      const attach = vi.fn(async () => undefined),
        done = vi.fn();
      const fetcher = vi.fn(async () =>
        Response.json(
          {
            ok: false,
            reason: "type-refused",
            code: "KST_UPLOAD_CONTENT_TYPE_NOT_ALLOWED",
            fault: "user",
            message: "Type refused",
            repair: { id: "correct-storage-request" },
          },
          { status: 400 },
        ),
      );
      vi.stubGlobal("fetch", fetcher);
      await render(() => (
        <ConfirmedUpload
          label="Upload file"
          confirmation="Store photo"
          accept="image/png"
          grant={async () => {
            if (phase === "grant")
              throw Object.assign(new Error("No request user"), {
                code: "KST_STORAGE_REQUEST_INVALID",
              });
            return "token";
          }}
          attach={attach}
          onDone={done}
        />
      ));
      await click("Upload file");
      await waitUntil(() => dialog() !== null);
      await chooseFile();
      await click("Confirm");
      await waitUntil(() => dialog()?.querySelector('[role="alert"]') != null);
      // A wrong file type is one the person can fix; an invalid request is not.
      expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(
        phase === "grant" ? "The action failed." : "This file type is not allowed.",
      );
      expect(fetcher).toHaveBeenCalledTimes(phase === "grant" ? 0 : 1);
      expect(attach).not.toHaveBeenCalled();
      expect(done).not.toHaveBeenCalled();
    },
  );
  test("cancel before or after choosing sends nothing and confirmation requires a file", async () => {
    const grant = vi.fn(async () => "token"),
      attach = vi.fn(async () => undefined),
      fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    await render(() => (
      <ConfirmedUpload
        label="Upload file"
        confirmation="Store photo. A file already there is replaced."
        accept="image/png"
        grant={grant}
        attach={attach}
      />
    ));
    await click("Upload file");
    await waitUntil(() => dialog() !== null);
    expect(button("Confirm").disabled).toBe(true);
    await click("Cancel");
    await waitUntil(() => dialog() === null);
    await click("Upload file");
    await waitUntil(() => dialog() !== null);
    await chooseFile();
    expect(dialog()?.querySelector('[data-slot="chosen-file"]')?.textContent).toBe(
      "写真.png, 11 B",
    );
    await click("Cancel");
    await waitUntil(() => dialog() === null);
    expect(grant).not.toHaveBeenCalled();
    expect(attach).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });
  test("the drop zone refuses a file outside accept or several files; Remove returns to it", async () => {
    vi.stubGlobal("fetch", vi.fn());
    await render(() => (
      <ConfirmedUpload
        label="Upload file"
        confirmation="Store photo"
        accept="image/png"
        grant={async () => "token"}
        attach={async () => undefined}
      />
    ));
    await click("Upload file");
    await waitUntil(() => dialog() !== null);
    const zone = () => dialog()!.querySelector<HTMLElement>('[data-slot="file-drop-zone"]');
    const drop = async (files: File[]) => {
      const event = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { value: { files } });
      zone()!.dispatchEvent(event);
      await settle();
    };
    const text = new File(["x"], "notes.txt", { type: "text/plain" });
    await drop([text]);
    expect(dialog()!.querySelector('[role="alert"]')?.textContent).toContain(
      "notes.txt is not an accepted file type (PNG).",
    );
    expect(button("Confirm").disabled).toBe(true);
    const png = new File(["image bytes"], "a.png", { type: "image/png" });
    await drop([png, png]);
    expect(dialog()!.querySelector('[role="alert"]')?.textContent).toContain("Choose one file.");
    await drop([png]);
    expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
    expect(zone()).toBeNull();
    expect(button("Confirm").disabled).toBe(false);
    dialog()!.querySelector<HTMLButtonElement>('button[aria-label="Remove a.png"]')!.click();
    await settle();
    expect(zone()).not.toBeNull();
    expect(button("Confirm").disabled).toBe(true);
  });
  test("orders grant/upload/attach, retains failed selection and retries without onDone", async () => {
    const calls: string[] = [],
      values: unknown[] = [];
    let attempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        calls.push("upload");
        expect(new Headers(init.headers).get("x-karst-filename")).toBe(
          encodeURIComponent("写真.png"),
        );
        return Response.json({
          ok: true,
          value: { ref: new Headers(init.headers).get("x-karst-content-sha256") },
        });
      }),
    );
    await render(() => (
      <ConfirmedUpload
        label="Upload file"
        confirmation="Store photo"
        accept="image/png"
        grant={async () => {
          // Only the attach is the write an exported app's Router refreshes from.
          calls.push(actionDepth > 0 ? "grant in an action" : "grant");
          return "token";
        }}
        attach={async (value) => {
          calls.push(actionDepth > 0 ? "attach" : "attach outside an action");
          values.push(value);
          if (++attempts === 1)
            throw new Error("KST_STORAGE_OBJECT_MISSING reupload-or-correct-blob-ref");
        }}
        onDone={() => calls.push("done")}
      />
    ));
    await click("Upload file");
    await waitUntil(() => dialog() !== null);
    await chooseFile();
    await click("Confirm");
    await waitUntil(() => dialog()?.querySelector('[role="alert"]') !== null);
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe("The action failed.");
    expect(calls).toEqual(["grant", "upload", "attach"]);
    expect(button("Confirm").disabled).toBe(false);
    await click("Confirm");
    await waitUntil(() => dialog() === null);
    expect(calls).toEqual(["grant", "upload", "attach", "grant", "upload", "attach", "done"]);
    expect(values).toEqual([
      expect.objectContaining({ name: "写真.png" }),
      expect.objectContaining({ name: "写真.png" }),
    ]);
    expect(values[0]).toEqual(values[1]);
  });
});
