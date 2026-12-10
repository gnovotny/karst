// @vitest-environment jsdom
import type { JSX } from "@solidjs/web";
import { flush } from "solid-js";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import {
  CreateRecordForm,
  type CreateRecordField,
} from "../src/solid/composite/create-record-form";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

const IMAGES = "image/png,image/jpeg";
const FIELDS: readonly CreateRecordField[] = [
  { name: "title", label: "Title", input: "text", required: true },
  { name: "receipt", label: "Receipt", input: "file", required: true },
];

let restoreDom: (() => void) | undefined;
const mounted: Array<{ dispose(): void }> = [];
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
afterEach(() => {
  while (mounted.length) mounted.pop()!.dispose();
  vi.unstubAllGlobals();
});
async function settle(): Promise<void> {
  flush();
  await tick();
  flush();
}
async function render(fn: () => JSX.Element): Promise<HTMLElement> {
  const view = mount(fn);
  mounted.push(view);
  await settle();
  return view.host;
}
function button(text: string): HTMLButtonElement {
  const matches = [...document.querySelectorAll<HTMLButtonElement>("button")].filter(
    (element) => element.textContent?.trim() === text,
  );
  expect(matches).toHaveLength(1);
  return matches[0]!;
}
async function click(text: string): Promise<void> {
  button(text).click();
  await settle();
}
async function type(root: HTMLElement, value: string): Promise<void> {
  const input = root.querySelector<HTMLInputElement>('input[type="text"]')!;
  input.value = value;
  input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await settle();
}
/** A browser-like File: the storage runtime streams it. */
function file(name: string, type: string, size = 11): File {
  const bytes = new Uint8Array(size);
  const chosen = new File([bytes], name, { type });
  Object.defineProperty(chosen, "stream", {
    value: () =>
      new ReadableStream({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      }),
  });
  return chosen;
}
async function choose(root: HTMLElement, chosen: File): Promise<void> {
  const input = root.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [chosen] });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await settle();
}
const fieldError = (root: HTMLElement) =>
  root.querySelector('[data-slot="field-error"]')?.textContent;
/** Answers each upload with its client hash as the ref, as storage does. */
function storage(calls: string[], answer?: () => Response | undefined) {
  const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
    calls.push("upload");
    return (
      answer?.() ??
      Response.json({
        ok: true,
        value: { ref: new Headers(init.headers).get("x-karst-content-sha256") },
      })
    );
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

describe("a file field of CreateRecordForm", () => {
  test("empty shows a drop zone with the types and cap; a file over the cap or of another type is refused and not kept", async () => {
    const host = await render(() => (
      <CreateRecordForm
        fields={FIELDS}
        fileAccept={{ receipt: IMAGES }}
        maxFileBytes={100}
        grantUpload={async () => "token"}
        run={async () => {}}
      />
    ));
    const zone = () => host.querySelector('[data-slot="file-drop-zone"]');
    expect(zone()?.textContent).toContain("PNG or JPEG, up to 1 KB");
    expect(host.querySelector('input[type="file"]')?.getAttribute("accept")).toBe(IMAGES);
    await choose(host, file("scan.png", "image/png", 101));
    expect(fieldError(host)).toBe("scan.png is larger than 1 KB.");
    expect(zone()).not.toBeNull();
    await choose(host, file("notes.txt", "text/plain"));
    expect(fieldError(host)).toBe("notes.txt is not an accepted file type (PNG or JPEG).");
    expect(zone()).not.toBeNull();
    // A chosen file replaces the zone and clears the refusal; Remove brings the zone back.
    await choose(host, file("scan.png", "image/png"));
    expect(host.querySelector('[data-slot="chosen-file"]')?.textContent).toBe("scan.png, 11 B");
    expect(fieldError(host)).toBeUndefined();
    host.querySelector<HTMLButtonElement>('button[aria-label="Remove scan.png"]')!.click();
    await settle();
    expect(zone()).not.toBeNull();
  });

  test("without maxFileBytes the host's limit applies: the hint names no cap and the host's refusal shows on the field", async () => {
    const calls: string[] = [];
    storage(calls, () =>
      Response.json(
        {
          ok: false,
          reason: "over-max",
          code: "KST_STORAGE_QUOTA_EXCEEDED",
          fault: "user",
          message: "Too large",
          repair: { id: "correct-storage-request" },
        },
        { status: 413 },
      ),
    );
    const run = vi.fn(async () => {});
    const host = await render(() => (
      <CreateRecordForm
        fields={FIELDS}
        fileAccept={{ receipt: IMAGES }}
        grantUpload={async () => "token"}
        run={run}
      />
    ));
    expect(host.querySelector('[data-slot="file-drop-zone"]')?.textContent).toContain(
      "PNG or JPEG",
    );
    expect(host.querySelector('[data-slot="file-drop-zone"]')?.textContent).not.toContain("up to");
    await type(host, "Lunch");
    await choose(host, file("scan.png", "image/png", 2_000_000));
    expect(host.querySelector('[data-slot="chosen-file"]')).not.toBeNull();
    await click("Create");
    await waitUntil(() => fieldError(host) !== undefined);
    expect(fieldError(host)).toBe("The file is too large.");
    expect(calls).toEqual(["upload"]);
    expect(run).not.toHaveBeenCalled();
  });

  test("a failed grant shows on the field and neither uploads nor runs", async () => {
    const calls: string[] = [];
    storage(calls);
    const run = vi.fn(async () => {});
    const host = await render(() => (
      <CreateRecordForm
        fields={FIELDS}
        grantUpload={async () => {
          throw new Error("Uploads are closed.");
        }}
        run={run}
      />
    ));
    await type(host, "Lunch");
    await choose(host, file("scan.png", "image/png"));
    await click("Create");
    await waitUntil(() => fieldError(host) !== undefined);
    expect(fieldError(host)).toBe("Uploads are closed.");
    expect(calls).toEqual([]);
    expect(run).not.toHaveBeenCalled();
    expect(host.querySelector('[data-slot="chosen-file"]')).not.toBeNull();
  });

  test("with two file fields a refused second upload runs nothing; the first file's upload stays behind", async () => {
    const calls: string[] = [];
    let uploads = 0;
    storage(calls, () =>
      ++uploads === 2
        ? Response.json(
            {
              ok: false,
              reason: "type-refused",
              code: "KST_UPLOAD_CONTENT_TYPE_NOT_ALLOWED",
              fault: "user",
              message: "Type refused",
              repair: { id: "correct-storage-request" },
            },
            { status: 415 },
          )
        : undefined,
    );
    const run = vi.fn(async () => {});
    const grants: string[] = [];
    const host = await render(() => (
      <CreateRecordForm
        fields={[...FIELDS, { name: "invoice", label: "Invoice", input: "file", required: false }]}
        grantUpload={async (field) => {
          grants.push(field);
          return "token";
        }}
        run={run}
      />
    ));
    await type(host, "Lunch");
    const inputs = host.querySelectorAll<HTMLInputElement>('input[type="file"]');
    for (const [input, chosen] of [
      [inputs[0]!, file("scan.png", "image/png")],
      [inputs[1]!, file("invoice.pdf", "application/pdf")],
    ] as const) {
      Object.defineProperty(input, "files", { configurable: true, value: [chosen] });
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await settle();
    }
    await click("Create");
    await waitUntil(() => fieldError(host) !== undefined);
    expect(grants).toEqual(["receipt", "invoice"]);
    expect(calls).toEqual(["upload", "upload"]);
    expect(run).not.toHaveBeenCalled();
    // The refusal is the second field's; both files stay for the retry.
    const errors = [...host.querySelectorAll('[data-slot="field-error"]')].map(
      (node) => node.closest('[data-slot="field"]')?.querySelector("label")?.textContent,
    );
    expect(errors).toEqual(["Invoice"]);
    expect(host.querySelectorAll('[data-slot="chosen-file"]')).toHaveLength(2);
  });

  test("a required file blocks submit; submit grants, uploads, then runs with { ref, name }", async () => {
    const calls: string[] = [];
    const submitted: unknown[] = [];
    storage(calls);
    const host = await render(() => (
      <CreateRecordForm
        fields={FIELDS}
        fileAccept={{ receipt: IMAGES }}
        grantUpload={async (field) => {
          calls.push(`grant ${field}`);
          return "token";
        }}
        run={async (values) => {
          calls.push("run");
          submitted.push(values);
        }}
      />
    ));
    await type(host, "Lunch");
    await click("Create");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Required: Receipt");
    expect(calls).toEqual([]);
    await choose(host, file("写真.png", "image/png"));
    await click("Create");
    await waitUntil(() => submitted.length === 1);
    expect(calls).toEqual(["grant receipt", "upload", "run"]);
    expect(submitted).toEqual([
      { title: "Lunch", receipt: { ref: expect.stringMatching(/^sha256-/u), name: "写真.png" } },
    ]);
    // A save resets the form: the zone is back for the next record.
    await waitUntil(() => host.querySelector('[data-slot="file-drop-zone"]') !== null);
  });

  test("uploading shows progress and disables Remove; a refused upload shows on the field, runs nothing and keeps the file", async () => {
    const calls: string[] = [];
    let answer: (response: Response) => void = () => {};
    const fetcher = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          calls.push("upload");
          answer = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetcher);
    const run = vi.fn(async () => {});
    const host = await render(() => (
      <CreateRecordForm
        fields={FIELDS}
        fileAccept={{ receipt: IMAGES }}
        grantUpload={async () => "token"}
        run={run}
      />
    ));
    await type(host, "Lunch");
    await choose(host, file("scan.png", "image/png"));
    await click("Create");
    await waitUntil(() => calls.length === 1);
    await settle();
    expect(host.querySelector('[aria-label="Uploading Receipt"]')).not.toBeNull();
    expect(
      host.querySelector<HTMLButtonElement>('button[aria-label="Remove scan.png"]')!.disabled,
    ).toBe(true);
    answer(
      Response.json(
        {
          ok: false,
          reason: "type-refused",
          code: "KST_UPLOAD_CONTENT_TYPE_NOT_ALLOWED",
          fault: "user",
          message: "Type refused",
          repair: { id: "correct-storage-request" },
        },
        { status: 415 },
      ),
    );
    await waitUntil(() => fieldError(host) !== undefined);
    expect(fieldError(host)).toBe("This file type is not allowed.");
    expect(run).not.toHaveBeenCalled();
    expect(host.querySelector('[aria-label="Uploading Receipt"]')).toBeNull();
    expect(host.querySelector('[data-slot="chosen-file"]')?.textContent).toBe("scan.png, 11 B");
    expect(button("Create").disabled).toBe(false);
    // Another file clears the refusal.
    host.querySelector<HTMLButtonElement>('button[aria-label="Remove scan.png"]')!.click();
    await settle();
    expect(fieldError(host)).toBeUndefined();
  });

  test("a refused create keeps the chosen file; the retry uploads it again", async () => {
    const calls: string[] = [];
    storage(calls);
    let attempts = 0;
    const host = await render(() => (
      <CreateRecordForm
        fields={FIELDS}
        grantUpload={async () => {
          calls.push("grant");
          return "token";
        }}
        run={async () => {
          calls.push("run");
          if (++attempts === 1) throw new Error("An expense with this title exists.");
        }}
      />
    ));
    await type(host, "Lunch");
    await choose(host, file("scan.png", "image/png"));
    await click("Create");
    await waitUntil(() => host.querySelector('[role="alert"]') !== null);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "An expense with this title exists.",
    );
    expect(host.querySelector('[data-slot="chosen-file"]')?.textContent).toBe("scan.png, 11 B");
    await click("Create");
    await waitUntil(() => attempts === 2);
    expect(calls).toEqual(["grant", "upload", "run", "grant", "upload", "run"]);
  });

  test("an edit form shows the stored file; a new file replaces it and Remove clears it to null", async () => {
    const calls: string[] = [];
    storage(calls);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        // FileView's metadata read of the stored file.
        if (init.method === "HEAD")
          return new Response(null, {
            headers: {
              "x-karst-storage-content-type": "application/pdf",
              "content-length": "42",
              "cache-control": "private,no-store",
            },
          });
        calls.push(`upload ${url}`);
        return Response.json({
          ok: true,
          value: { ref: new Headers(init.headers).get("x-karst-content-sha256") },
        });
      }),
    );
    const stored = { ref: `sha256-${"a".repeat(64)}`, name: "old.pdf" };
    const saved: unknown[] = [];
    await render(() => (
      <CreateRecordForm
        fields={[
          { name: "title", label: "Title", input: "text", required: true },
          { name: "receipt", label: "Receipt", input: "file", required: false },
        ]}
        loadInitialValues={async () => ({ title: "Lunch", receipt: stored })}
        grantUpload={async () => "token"}
        run={async (values) => {
          saved.push(values);
        }}
      />
    ));
    const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
    const open = async () => {
      await click("Edit");
      await waitUntil(
        () => document.querySelector('[role="dialog"] [data-slot="stored-file"]') !== null,
      );
    };
    // Saved unchanged, the stored value goes back as it was.
    await open();
    await waitUntil(() => dialog().textContent?.includes("old.pdf") === true);
    await click("Save");
    await waitUntil(() => saved.length === 1);
    expect(saved[0]).toEqual({ title: "Lunch", receipt: stored });
    // Remove, then choose a new file: it uploads and replaces the stored one.
    await open();
    dialog().querySelector<HTMLButtonElement>('button[aria-label="Remove Receipt"]')!.click();
    await settle();
    await choose(dialog(), file("new.pdf", "application/pdf"));
    await click("Save");
    await waitUntil(() => saved.length === 2);
    expect(calls).toEqual(["upload /storage"]);
    expect(saved[1]).toEqual({
      title: "Lunch",
      receipt: { ref: expect.stringMatching(/^sha256-/u), name: "new.pdf" },
    });
    // Remove alone clears the field.
    await open();
    dialog().querySelector<HTMLButtonElement>('button[aria-label="Remove Receipt"]')!.click();
    await settle();
    await click("Save");
    await waitUntil(() => saved.length === 3);
    expect(saved[2]).toEqual({ title: "Lunch", receipt: null });
  });
});
