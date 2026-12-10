/**
 * Image preparation (`chat-attachments.ts`) in Chrome, which jsdom cannot stand in for: it has no
 * `createImageBitmap` and no canvas encoder. Scaling to the long edge, the transparency check that
 * picks PNG or JPEG, a JPEG keeping its white, the PNG scaled down until it fits, the JPEG over the
 * limit refused, undecodable bytes refused, and SVG attached as text. The module runs unbundled:
 * Node strips its types.
 *
 * Under KARST_RECORD_MEASUREMENTS=1 one more case records what a typical screenshot, long page,
 * photo and logo encode to, into `.karst/performance-work/helm-attachments-stage-d/sizes.json`.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src/chat-attachments.ts", import.meta.url));
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const ORIGIN = "http://attachments.test";
const RECORD = process.env.KARST_RECORD_MEASUREMENTS === "1";

// Painters draw test images in the page; `summary` decodes a prepared image again and samples it.
const PAGE = `<!doctype html><html><body><script type="module">
  import * as attachments from "./chat-attachments";
  const noise = (canvas, alpha) => {
    const context = canvas.getContext("2d");
    const image = context.createImageData(canvas.width, canvas.height);
    for (let at = 0; at < image.data.length; at += 65536)
      crypto.getRandomValues(image.data.subarray(at, at + 65536));
    if (!alpha) for (let at = 3; at < image.data.length; at += 4) image.data[at] = 255;
    else for (let at = 3; at < image.data.length; at += 4) image.data[at] |= 128;
    context.putImageData(image, 0, 0);
  };
  const painters = {
    // White, a red right half, a blue square: fully opaque.
    opaque(canvas) {
      const context = canvas.getContext("2d");
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = "#f00";
      context.fillRect(canvas.width / 2, 0, canvas.width / 2, canvas.height);
      context.fillStyle = "#00f";
      context.fillRect(0, 0, canvas.width / 8, canvas.width / 8);
    },
    // Opaque but for a transparent hole in the middle.
    hole(canvas) {
      painters.opaque(canvas);
      canvas.getContext("2d").clearRect(canvas.width / 4, canvas.height / 4, canvas.width / 2, canvas.height / 2);
    },
    // Opaque but for one pixel at alpha 254.
    pixel(canvas) {
      painters.opaque(canvas);
      const context = canvas.getContext("2d");
      const one = context.getImageData(0, canvas.height - 1, 1, 1);
      one.data[3] = 254;
      context.putImageData(one, 0, canvas.height - 1);
    },
    noise: (canvas) => noise(canvas, false),
    noiseAlpha: (canvas) => noise(canvas, true),
  };
  globalThis.attachments = attachments;
  globalThis.made = async (painter, width, height, name) => {
    const canvas = new OffscreenCanvas(width, height);
    painters[painter](canvas);
    return new File([await canvas.convertToBlob({ type: "image/png" })], name, { type: "image/png" });
  };
  globalThis.fromBase64 = (base64, name, type) =>
    new File([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))], name, { type });
  globalThis.summary = async (prepared, points) => {
    const bitmap = await createImageBitmap(attachments.imageBlob(prepared.image));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    context.drawImage(bitmap, 0, 0);
    return {
      kind: prepared.kind,
      mimeType: prepared.image.mimeType,
      width: prepared.width,
      height: prepared.height,
      decoded: [bitmap.width, bitmap.height],
      chars: prepared.image.data.length,
      pixels: points.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data]),
    };
  };
  globalThis.ready = true;
</script></body></html>`;

interface Summary {
  readonly kind: string;
  readonly mimeType: string;
  readonly width: number;
  readonly height: number;
  readonly decoded: readonly [number, number];
  readonly chars: number;
  readonly pixels: readonly (readonly [number, number, number, number])[];
}

let browser: Browser;
let page: Page;
let source: string;

beforeAll(async () => {
  source = stripTypeScriptTypes(await readFile(SRC, "utf8"), { mode: "strip" });
  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
});
afterAll(async () => {
  await browser?.close();
});
beforeEach(async () => {
  await page?.context().close();
  page = await (await browser.newContext()).newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route(`${ORIGIN}/**`, (route) => {
    const name = new URL(route.request().url()).pathname;
    if (name === "/") return route.fulfill({ contentType: "text/html", body: PAGE });
    if (name === "/chat-attachments")
      return route.fulfill({ contentType: "text/javascript", body: source });
    return route.fulfill({ status: 404, body: name });
  });
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => (globalThis as { ready?: boolean }).ready === true);
  expect(errors).toEqual([]);
});

/** Prepares a painted image and summarises the result at `points`, as sent. */
const prepared = (
  painter: string,
  width: number,
  height: number,
  points: readonly (readonly [number, number])[] = [],
): Promise<Summary> =>
  page.evaluate(
    async ({ painter, width, height, points }) => {
      const page = globalThis as unknown as PageGlobals;
      const file = await page.made(painter, width, height, `${painter}.png`);
      return page.summary(await page.attachments.preparePhoto(file), points);
    },
    { painter, width, height, points },
  );

/** The refusal message preparing `file` throws, from a painted image or bytes. */
const refusal = (
  file:
    | { readonly painter: string; readonly width: number; readonly height: number }
    | {
        readonly base64: string;
        readonly name: string;
        readonly type: string;
      },
): Promise<string> =>
  page.evaluate(async (file) => {
    const page = globalThis as unknown as PageGlobals;
    const made =
      "painter" in file
        ? await page.made(file.painter, file.width, file.height, `${file.painter}.png`)
        : page.fromBase64(file.base64, file.name, file.type);
    try {
      await page.attachments.preparePhoto(made);
      return "prepared";
    } catch (error) {
      return `${(error as Error).constructor.name}: ${(error as Error).message}`;
    }
  }, file);

interface PageGlobals {
  readonly attachments: typeof import("../src/chat-attachments");
  made(painter: string, width: number, height: number, name: string): Promise<File>;
  fromBase64(base64: string, name: string, type: string): File;
  summary(prepared: unknown, points: readonly (readonly [number, number])[]): Promise<Summary>;
}

const near = (pixel: readonly number[], expected: readonly number[]) =>
  pixel.every((value, index) => Math.abs(value - expected[index]!) <= 12);

describe("image preparation in Chrome", () => {
  it("scales an opaque image to the 1568 px long edge and sends a JPEG that keeps its colours", async () => {
    const result = await prepared("opaque", 4000, 2000, [
      [1200, 400],
      [600, 600],
      [50, 50],
      [1567, 783],
    ]);
    expect(result).toMatchObject({
      kind: "image",
      mimeType: "image/jpeg",
      width: 1568,
      height: 784,
      decoded: [1568, 784],
    });
    const [red, white, blue, corner] = result.pixels;
    expect(near(red!, [255, 0, 0, 255])).toBe(true);
    // White stays white, not the black a JPEG of transparent pixels would show.
    expect(near(white!, [255, 255, 255, 255])).toBe(true);
    expect(near(blue!, [0, 0, 255, 255])).toBe(true);
    expect(near(corner!, [255, 0, 0, 255])).toBe(true);
  });

  it("an odd downscale leaves no edge pixel transparent, so the image stays a JPEG", async () => {
    expect(await prepared("opaque", 3001, 1999)).toMatchObject({
      mimeType: "image/jpeg",
      width: 1568,
      height: 1044,
    });
    expect(await prepared("opaque", 7, 5000)).toMatchObject({ mimeType: "image/jpeg", width: 2 });
  });

  it("an image smaller than the edge keeps its size", async () => {
    expect(await prepared("opaque", 640, 480)).toMatchObject({ width: 640, height: 480 });
  });

  it("a transparent pixel sends a PNG that keeps its transparency", async () => {
    const hole = await prepared("hole", 800, 600, [
      [400, 300],
      [10, 590],
    ]);
    expect(hole).toMatchObject({ mimeType: "image/png", width: 800, height: 600 });
    expect(hole.pixels[0]![3]).toBe(0);
    expect(hole.pixels[1]).toEqual([255, 255, 255, 255]);
    expect(await prepared("pixel", 300, 200)).toMatchObject({ mimeType: "image/png" });
  });

  it("a PNG over 1,500,000 base64 characters is scaled down until it fits", async () => {
    const result = await prepared("noiseAlpha", 2000, 2000);
    expect(result.mimeType).toBe("image/png");
    expect(result.chars).toBeLessThanOrEqual(1_500_000);
    expect(result.width).toBeLessThan(1568);
    expect(result.width).toBe(result.height);
    expect(result.decoded).toEqual([result.width, result.height]);
  });

  it("a JPEG over the limit refuses with a message", async () => {
    expect(await refusal({ painter: "noise", width: 1568, height: 1568 })).toBe(
      "AttachmentRefusal: noise.png is too large to attach.",
    );
  });

  it("SVG attaches as a text file; bytes that do not decode refuse", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>';
    expect(
      await page.evaluate(async (base64) => {
        const page = globalThis as unknown as PageGlobals;
        const file = page.fromBase64(base64, "logo.svg", "image/svg+xml");
        return page.attachments.prepareAttachment(file);
      }, Buffer.from(svg).toString("base64")),
    ).toEqual({
      kind: "file",
      file: { name: "logo.svg", text: svg },
      size: svg.length,
      budget: 70,
    });
    expect(
      await refusal({
        base64: Buffer.from("not an image").toString("base64"),
        name: "shot.png",
        type: "image/png",
      }),
    ).toBe("AttachmentRefusal: shot.png could not be read as an image.");
  });

  // The stage D receipt: a typical screenshot and a long page are Chrome screenshots of a
  // text-heavy page (Helm's spec); the photo and logo are files Pop!_OS installs.
  it.skipIf(!RECORD)(
    "records the encoded size of a screenshot, long page, photo and logo",
    async () => {
      const spec = await readFile(`${ROOT}docs/specs/helm.md`, "utf8");
      const shots = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
      });
      const doc = await shots.newPage();
      await doc.setContent(docPage(spec));
      const screenshot = await doc.screenshot();
      const longPage = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const long = await longPage.newPage();
      await long.setContent(docPage(spec));
      const fullPage = await long.screenshot({ fullPage: true });
      await shots.close();
      await longPage.close();
      const samples: { label: string; name: string; type: string; bytes: Buffer }[] = [
        { label: "screenshot", name: "screenshot.png", type: "image/png", bytes: screenshot },
        { label: "long page", name: "long-page.png", type: "image/png", bytes: fullPage },
      ];
      for (const [label, path, type] of [
        ["photo", "/usr/share/backgrounds/pop/benjamin-voros-250200.jpg", "image/jpeg"],
        ["logo", "/usr/share/pixmaps/vscode.png", "image/png"],
      ] as const)
        if (existsSync(path))
          samples.push({ label, name: path.split("/").at(-1)!, type, bytes: await readFile(path) });
      const rows = [];
      for (const sample of samples) {
        const row = await page.evaluate(
          async ({ base64, name, type }) => {
            const page = globalThis as unknown as PageGlobals;
            const file = page.fromBase64(base64, name, type);
            const bitmap = await createImageBitmap(file);
            const source = [bitmap.width, bitmap.height];
            bitmap.close();
            const started = performance.now();
            const result = await page.attachments.preparePhoto(file);
            const ms = Math.round(performance.now() - started);
            return {
              source,
              mimeType: result.image.mimeType,
              size: [result.width, result.height],
              base64Chars: result.image.data.length,
              ms,
            };
          },
          { base64: sample.bytes.toString("base64"), name: sample.name, type: sample.type },
        );
        rows.push({
          label: sample.label,
          file: sample.name,
          fileBytes: sample.bytes.length,
          ...row,
        });
      }
      const out = `${ROOT}.karst/performance-work/helm-attachments-stage-d`;
      await mkdir(out, { recursive: true });
      await writeFile(`${out}/sizes.json`, `${JSON.stringify(rows, null, 2)}\n`);
      expect(rows.length).toBeGreaterThanOrEqual(2);
    },
  );
});

/** A plain document page holding `markdown`'s lines, styled like an app's docs view. */
function docPage(markdown: string): string {
  const escape = (text: string) =>
    text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const body = markdown
    .split(/\n{2,}/)
    .map((block) =>
      block.startsWith("#")
        ? `<h2>${escape(block.replace(/^#+\s*/, ""))}</h2>`
        : block.startsWith("|")
          ? `<pre>${escape(block)}</pre>`
          : `<p>${escape(block)}</p>`,
    )
    .join("\n");
  return `<!doctype html><html><head><style>
    body { margin: 0; font: 15px/1.55 system-ui, sans-serif; color: #1f2328; background: #fff; display: flex; }
    nav { width: 240px; background: #f6f8fa; border-right: 1px solid #d0d7de; padding: 24px; min-height: 100vh; }
    nav a { display: block; color: #0969da; margin: 6px 0; }
    main { max-width: 860px; padding: 32px 48px; }
    h2 { border-bottom: 1px solid #d0d7de; padding-bottom: 6px; }
    pre { background: #f6f8fa; padding: 12px; font-size: 12px; overflow: hidden; border-radius: 6px; }
  </style></head><body><nav>${["Overview", "Rulings", "Stages", "Verification", "Exclusions"]
    .map((item) => `<a href="#">${item}</a>`)
    .join("")}</nav><main>${body}</main></body></html>`;
}
