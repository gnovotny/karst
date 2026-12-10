// @vitest-environment jsdom
import type { JSX } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import { ImageGallery } from "../src/solid/composite/image-gallery";
import {
  TILE_GAP,
  TILE_ROW_HEIGHT,
  layoutTileRows,
  tileAspect,
} from "../src/solid/composite/image-gallery-layout";
import {
  FITTED,
  MAX_SCALE,
  clampScale,
  keepOnStage,
  swipeDirection,
  viewerCommand,
  wheelScale,
  wrapIndex,
  zoomAround,
} from "../src/solid/composite/image-viewer-zoom";
import {
  Carousel,
  CarouselContent,
  CarouselIndicators,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
} from "../src/solid/ui/carousel";
import { Image } from "../src/solid/ui/image";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

const REF = `sha256-${"a".repeat(64)}`;
const mounted: Array<{ dispose: () => void }> = [];
let restoreDom: (() => void) | undefined;
const PriorImage = window.Image;
// Embla measures offset boxes, which jsdom leaves at zero: give the viewport and each slide 100px.
const OFFSETS = ["offsetWidth", "offsetHeight", "offsetLeft"] as const;
const priorOffsets = OFFSETS.map((name) =>
  Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)!,
);
function installSlideLayout(): void {
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get: () => 100,
  });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get: () => 100,
  });
  Object.defineProperty(HTMLElement.prototype, "offsetLeft", {
    configurable: true,
    get(this: HTMLElement) {
      return this.parentElement === null ? 0 : 100 * [...this.parentElement.children].indexOf(this);
    },
  });
}
/** Kobalte preloads through `new window.Image()`; URLs containing "broken" fail, others load. */
class LoadingImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(value: string) {
    queueMicrotask(() => (value.includes("broken") ? this.onerror : this.onload)?.());
  }
}
beforeAll(() => {
  restoreDom = installCatalogDomShims();
  installSlideLayout();
  window.Image = LoadingImage as unknown as typeof window.Image;
});
afterAll(() => {
  restoreDom?.();
  window.Image = PriorImage;
  OFFSETS.forEach((name, index) =>
    Object.defineProperty(HTMLElement.prototype, name, priorOffsets[index]!),
  );
});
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
const inert = (control: HTMLButtonElement): boolean =>
  control.getAttribute("aria-disabled") === "true";
const arrow = (target: Element, key: string) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
const button = (root: ParentNode, name: string): HTMLButtonElement =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.getAttribute("aria-label") === name,
  )!;

describe("Image", () => {
  test("a URL shows the image once loaded; a failed URL shows its alt text", async () => {
    const [src, setSrc] = createSignal("https://example.com/photo.png");
    const host = await render(() => <Image src={src()} alt="Harbor at dusk" />);
    await waitUntil(() => host.querySelector("img") !== null);
    expect(host.querySelector("img")?.getAttribute("src")).toBe("https://example.com/photo.png");
    expect(host.querySelector("img")?.alt).toBe("Harbor at dusk");
    setSrc("https://example.com/broken.png");
    await settle();
    await waitUntil(() => host.textContent === "Harbor at dusk");
    expect(host.querySelector("img")).toBeNull();
  });

  test("a blob value pulses while its storage read is pending, then loads from storage", async () => {
    let complete!: (value: Response) => void;
    const fetcher = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          complete = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetcher);
    const host = await render(() => <Image src={{ ref: REF, name: "photo.png" }} alt="Product" />);
    expect(host.querySelector(".animate-pulse")).not.toBeNull();
    expect(host.textContent).toBe("");
    complete(metadata());
    await settle();
    await waitUntil(() => host.querySelector("img") !== null);
    expect(host.querySelector("img")?.getAttribute("src")).toBe(`/storage/${REF}`);
    expect(fetcher.mock.calls[0]).toMatchObject([`/storage/${REF}`, { method: "HEAD" }]);
  });

  test("a refused or malformed blob value shows alt with the refusal code", async () => {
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
      <>
        <Image src={{ ref: REF }} alt="Missing" />
        <Image src={{ ref: "invalid" }} alt="Malformed" />
      </>
    ));
    await waitUntil(
      () => host.textContent?.includes("Missing (KST_STORAGE_ACCESS_DENIED)") === true,
    );
    expect(host.textContent).toContain("Malformed (KST_STORAGE_METADATA_PROTOCOL_FAILED)");
    expect(host.querySelector(".animate-pulse")).toBeNull();
  });

  test("a caption renders a figure; aspectRatio frames the image", async () => {
    const host = await render(() => (
      <Image
        src="https://example.com/a.png"
        alt="Bridge"
        caption="The old bridge"
        aspectRatio={4 / 3}
        fit="contain"
      />
    ));
    await waitUntil(() => host.querySelector("img") !== null);
    expect(host.querySelector("figure figcaption")?.textContent).toBe("The old bridge");
    expect(
      host.querySelector<HTMLElement>("figure > div")?.style.getPropertyValue("aspect-ratio"),
    ).toMatch(/^1\.333/);
    expect(host.querySelector("img")?.classList.contains("object-contain")).toBe(true);
  });
});

describe("Carousel", () => {
  const slides = () => (
    <Carousel label="Plans">
      <CarouselContent>
        <CarouselItem>Starter</CarouselItem>
        <CarouselItem>Team</CarouselItem>
        <CarouselItem aria-label="Biggest plan">Enterprise</CarouselItem>
      </CarouselContent>
      <CarouselPrevious />
      <CarouselIndicators />
      <CarouselNext />
    </Carousel>
  );
  const current = (host: HTMLElement) =>
    [...host.querySelectorAll("[aria-current='true']")].map((dot) =>
      dot.getAttribute("aria-label"),
    );

  test("labels the region and slides; previous is disabled at the start and next at the end", async () => {
    const host = await render(slides);
    const region = host.querySelector("[role='region']")!;
    expect(region.getAttribute("aria-roledescription")).toBe("carousel");
    expect(region.getAttribute("aria-label")).toBe("Plans");
    await waitUntil(() => host.querySelectorAll("[aria-label^='Go to slide']").length === 3);
    expect(
      [...host.querySelectorAll("[aria-roledescription='slide']")].map((slide) =>
        slide.getAttribute("aria-label"),
      ),
    ).toEqual(["1 of 3", "2 of 3", "Biggest plan"]);
    expect(inert(button(host, "Previous slide"))).toBe(true);
    expect(current(host)).toEqual(["Go to slide 1"]);
    button(host, "Next slide").click();
    await settle();
    expect(current(host)).toEqual(["Go to slide 2"]);
    expect(inert(button(host, "Previous slide"))).toBe(false);
    button(host, "Go to slide 3").click();
    await settle();
    expect(current(host)).toEqual(["Go to slide 3"]);
    expect(inert(button(host, "Next slide"))).toBe(true);
  });

  test("the control that reaches an end keeps focus, ignores clicks there, and arrow keys still work", async () => {
    const host = await render(slides);
    await waitUntil(() => host.querySelectorAll("[aria-label^='Go to slide']").length === 3);
    const next = button(host, "Next slide");
    next.focus();
    next.click();
    await settle();
    next.click();
    await settle();
    expect(current(host)).toEqual(["Go to slide 3"]);
    expect(inert(next)).toBe(true);
    expect(next.disabled).toBe(false);
    expect(document.activeElement).toBe(next);
    next.click();
    await settle();
    expect(current(host)).toEqual(["Go to slide 3"]);
    arrow(document.activeElement!, "ArrowLeft");
    await settle();
    expect(current(host)).toEqual(["Go to slide 2"]);
  });

  test("a key a slide control already handled does not move the carousel; an author onKeyDown runs first", async () => {
    const seen: string[] = [];
    const host = await render(() => (
      <Carousel
        onKeyDown={(event) => {
          seen.push(event.key);
          if (event.key === "ArrowLeft") event.preventDefault();
        }}
      >
        <CarouselContent>
          <CarouselItem>
            <div
              role="slider"
              tabindex="0"
              aria-label="Volume"
              onKeyDown={(event) => event.preventDefault()}
            />
          </CarouselItem>
          <CarouselItem>Two</CarouselItem>
        </CarouselContent>
        <CarouselIndicators />
      </Carousel>
    ));
    await waitUntil(() => host.querySelectorAll("[aria-label^='Go to slide']").length === 2);
    arrow(host.querySelector("[role='slider']")!, "ArrowRight");
    await settle();
    expect(current(host)).toEqual(["Go to slide 1"]);
    const region = host.querySelector("[role='region']")!;
    arrow(region, "ArrowRight");
    await settle();
    expect(current(host)).toEqual(["Go to slide 2"]);
    arrow(region, "ArrowLeft");
    await settle();
    expect(current(host)).toEqual(["Go to slide 2"]);
    expect(seen).toEqual(["ArrowRight", "ArrowRight", "ArrowLeft"]);
  });

  test("arrow keys move between slides except inside text entry; loop keeps both buttons enabled", async () => {
    const host = await render(() => (
      <Carousel loop>
        <CarouselContent>
          <CarouselItem>One</CarouselItem>
          <CarouselItem>
            <input aria-label="Note" />
          </CarouselItem>
        </CarouselContent>
        <CarouselPrevious />
        <CarouselIndicators />
        <CarouselNext />
      </Carousel>
    ));
    await waitUntil(() => host.querySelectorAll("[aria-label^='Go to slide']").length === 2);
    expect(inert(button(host, "Previous slide"))).toBe(false);
    const region = host.querySelector("[role='region']")!;
    region.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await settle();
    expect(current(host)).toEqual(["Go to slide 2"]);
    host
      .querySelector("input")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await settle();
    expect(current(host)).toEqual(["Go to slide 2"]);
    region.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await settle();
    expect(current(host)).toEqual(["Go to slide 1"]);
  });

  test("images build Image slides with controls, starting at startIndex", async () => {
    const host = await render(() => (
      <Carousel
        startIndex={1}
        images={[
          { src: "https://example.com/1.png", alt: "First" },
          { src: "https://example.com/2.png", alt: "Second", caption: "Second caption" },
        ]}
      />
    ));
    await waitUntil(() => host.querySelectorAll("img").length === 2);
    expect([...host.querySelectorAll("img")].map((img) => img.alt)).toEqual(["First", "Second"]);
    expect(host.querySelector("figcaption")?.textContent).toBe("Second caption");
    expect(current(host)).toEqual(["Go to slide 2"]);
    expect(inert(button(host, "Next slide"))).toBe(true);
  });
});

describe("ImageGallery", () => {
  const images = [
    { src: "https://example.com/1.png", alt: "Dock" },
    { src: "https://example.com/2.png", alt: "Pier" },
    { src: "https://example.com/3.png", alt: "Lighthouse", caption: "North light" },
  ];
  const dialog = () => document.body.querySelector<HTMLElement>("[role='dialog']");
  const shown = () => dialog()!.querySelector("img")!;
  const resetZoom = () =>
    [...dialog()!.querySelectorAll("button")].find((item) =>
      item.getAttribute("aria-label")?.startsWith("Reset zoom ("),
    )!;
  const counter = () => dialog()!.querySelector("[aria-live='polite']")?.textContent;
  const fire = async (target: Element, type: "load" | "error") => {
    target.dispatchEvent(new Event(type));
    await settle();
  };
  // With the keyup: Kobalte's Escape shortcut counts the keys still held.
  const press = async (target: Element, key: string) => {
    arrow(target, key);
    target.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true }));
    await settle();
  };

  test("a thumbnail opens the viewer at that image; steps wrap; Escape returns focus to the last image's thumbnail", async () => {
    const host = await render(() => <ImageGallery images={images} label="Harbor" />);
    expect(host.querySelector("ul")?.getAttribute("aria-label")).toBe("Harbor");
    expect(
      [...host.querySelectorAll("li > button")].map((item) => item.getAttribute("aria-label")),
    ).toEqual(["Dock", "Pier", "Lighthouse"]);
    expect(dialog()).toBeNull();
    const lighthouse = button(host, "Lighthouse");
    lighthouse.focus();
    lighthouse.click();
    await settle();
    await waitUntil(() => dialog()?.querySelector("img") != null);
    expect(counter()).toBe("3 of 3");
    expect(shown().alt).toBe("Lighthouse");
    expect(dialog()!.querySelector("figcaption")?.textContent).toBe("North light");
    button(dialog()!, "Next image").click();
    await settle();
    expect(counter()).toBe("1 of 3");
    expect(shown().alt).toBe("Dock");
    await press(dialog()!, "ArrowLeft");
    expect(counter()).toBe("3 of 3");
    await press(dialog()!, "ArrowRight");
    expect(shown().alt).toBe("Dock");
    // Closing returns focus to the thumbnail of the image last shown.
    await press(document.activeElement!, "Escape");
    await waitUntil(() => dialog() === null);
    await waitUntil(() => document.activeElement === button(host, "Dock"));
  });

  test("zoom scales the shown image by a CSS transform; 0 and the level button reset it", async () => {
    const host = await render(() => <ImageGallery images={images} />);
    button(host, "Pier").click();
    await settle();
    await waitUntil(() => dialog()?.querySelector("img") != null);
    expect(button(dialog()!, "Zoom in").disabled).toBe(true);
    await fire(shown(), "load");
    button(dialog()!, "Zoom in").click();
    await settle();
    expect(shown().style.transform).toBe("translate(0px, 0px) scale(1.5)");
    expect(resetZoom().textContent).toBe("150%");
    expect(resetZoom().getAttribute("aria-label")).toBe("Reset zoom (150%)");
    await press(dialog()!, "+");
    expect(resetZoom().textContent).toBe("225%");
    await press(dialog()!, "-");
    expect(resetZoom().textContent).toBe("150%");
    await press(dialog()!, "0");
    expect(resetZoom().textContent).toBe("100%");
    expect(resetZoom().disabled).toBe(true);
    await press(dialog()!, "+");
    resetZoom().click();
    await settle();
    expect(shown().style.transform).toBe("translate(0px, 0px) scale(1)");
  });

  test("a failed image shows its alt on the tile and an alert in the viewer", async () => {
    const host = await render(() => (
      <ImageGallery
        images={[images[0]!, { src: "https://example.com/broken.png", alt: "Wreck" }]}
      />
    ));
    await fire(host.querySelectorAll("li img")[1]!, "error");
    expect(button(host, "Wreck").textContent).toBe("Wreck");
    button(host, "Wreck").click();
    await settle();
    await waitUntil(() => dialog()?.querySelector("img") != null);
    await fire(shown(), "error");
    expect(dialog()!.querySelector("[role='alert']")?.textContent).toBe("Image unavailableWreck");
    expect(dialog()!.querySelector("img")).toBeNull();
    expect(button(dialog()!, "Zoom in").disabled).toBe(true);
  });

  test("a sideways touch swipe over a fitted image steps; a mouse drag or a press on a button does not", async () => {
    const host = await render(() => <ImageGallery images={images} />);
    button(host, "Dock").click();
    await settle();
    await waitUntil(() => dialog()?.querySelector("img") != null);
    const stage = shown().closest("figure")!.parentElement!;
    const swipe = async (start: Element, pointerType: string, fromX: number, toX: number) => {
      const at = (clientX: number) => ({
        bubbles: true,
        button: 0,
        pointerType,
        clientX,
        clientY: 100,
      });
      start.dispatchEvent(new PointerEvent("pointerdown", at(fromX)));
      stage.dispatchEvent(new PointerEvent("pointerup", at(toX)));
      await settle();
    };
    await swipe(stage, "mouse", 300, 100);
    expect(counter()).toBe("1 of 3");
    // The image follows the finger: a swipe to the left brings in the next image.
    await swipe(stage, "touch", 300, 100);
    expect(counter()).toBe("2 of 3");
    await swipe(stage, "touch", 100, 300);
    expect(counter()).toBe("1 of 3");
    await swipe(button(dialog()!, "Next image"), "touch", 300, 100);
    expect(counter()).toBe("1 of 3");
  });

  test("a loaded thumbnail takes its image's proportions, clamped to 5:2", async () => {
    const host = await render(() => <ImageGallery images={images} />);
    const tile = host.querySelector("li")!;
    expect(tile.style.width).toBe(`${TILE_ROW_HEIGHT}px`);
    const image = tile.querySelector("img")!;
    Object.defineProperty(image, "naturalWidth", { value: 1200 });
    Object.defineProperty(image, "naturalHeight", { value: 300 });
    await fire(image, "load");
    expect(tile.style.width).toBe(`${2.5 * TILE_ROW_HEIGHT}px`);
  });

  test("an image added before a loaded one leaves it its own proportions", async () => {
    const [shownImages, setShownImages] = createSignal(images.slice(0, 2));
    const host = await render(() => <ImageGallery images={shownImages()} />);
    const pier = host.querySelectorAll("li")[1]!;
    const image = pier.querySelector("img")!;
    Object.defineProperty(image, "naturalWidth", { value: 1200 });
    Object.defineProperty(image, "naturalHeight", { value: 600 });
    await fire(image, "load");
    expect(pier.style.width).toBe(`${2 * TILE_ROW_HEIGHT}px`);
    setShownImages([images[2]!, ...images.slice(0, 2)]);
    await settle();
    const tiles = [...host.querySelectorAll("li")];
    expect(tiles[2]).toBe(pier);
    expect(tiles.map((tile) => tile.style.width)).toEqual(
      [1, 1, 2].map((aspect) => `${aspect * TILE_ROW_HEIGHT}px`),
    );
  });

  test("justified rows: each full row spans the width with even gaps at one height near the target", () => {
    const aspects = [1.5, 1, 2, 1, 1, 0.6, 1.8, 1, 1.2, 0.8];
    const width = 900;
    const { boxes, height } = layoutTileRows(aspects, width);
    const rows = new Map<number, (typeof boxes)[number][]>();
    for (const box of boxes) rows.set(box.top, [...(rows.get(box.top) ?? []), box]);
    const tops = [...rows.keys()];
    for (const [top, row] of rows) {
      const isTrailing = top === tops.at(-1);
      expect(new Set(row.map((box) => box.height)).size).toBe(1);
      expect(row[0]!.left).toBe(0);
      for (let at = 1; at < row.length; at += 1)
        expect(row[at]!.left - (row[at - 1]!.left + row[at - 1]!.width)).toBe(TILE_GAP);
      if (!isTrailing) {
        expect(row.at(-1)!.left + row.at(-1)!.width).toBe(width);
        expect(Math.abs(row[0]!.height - TILE_ROW_HEIGHT)).toBeLessThan(TILE_ROW_HEIGHT / 2);
      }
    }
    // Rows stack with one gap between them, and the height ends at the last row's bottom.
    for (let at = 1; at < tops.length; at += 1)
      expect(tops[at]! - (tops[at - 1]! + rows.get(tops[at - 1]!)![0]!.height)).toBe(TILE_GAP);
    const last = boxes.at(-1)!;
    expect(height).toBe(last.top + last.height);
  });

  test("a row ends at the tile count whose height lands nearest the target", () => {
    // Two squares across 600 px stand 296 px high, three 195 px, four 144 px: three is nearest.
    const three = layoutTileRows([1, 1, 1, 1, 1, 1], 600).boxes;
    expect(three.map((box) => box.top)).toEqual([0, 0, 0, 203, 203, 203]);
    expect(three[0]!.height).toBe(195);
    // In 520 px three squares stand 168 px and two 256 px: the row takes the third tile even
    // though it drops below the target, since that lands nearer.
    expect(layoutTileRows([1, 1, 1], 520).boxes.map((box) => box.top)).toEqual([0, 0, 0]);
    // A tile wider than the column at the target closes a row on its own.
    expect(layoutTileRows([2.5, 1], 300).boxes.map((box) => box.top)).toEqual([0, 128]);
  });

  test("a trailing row fills the width only within its stretch; otherwise it keeps the row height", () => {
    // Four squares across 600 px: the fourth is left over and would need a 600 px row.
    const lone = layoutTileRows([1, 1, 1, 1], 600).boxes[3]!;
    expect(lone).toEqual({ left: 0, top: 203, width: TILE_ROW_HEIGHT, height: TILE_ROW_HEIGHT });
    // Five squares: the trailing pair would need 296 px, past the stretch, so they sit at 180.
    const pair = layoutTileRows([1, 1, 1, 1, 1], 600).boxes.slice(3);
    expect(pair.map((box) => [box.left, box.width, box.height])).toEqual([
      [0, 180, 180],
      [188, 180, 180],
    ]);
    // A trailing pair of wide tiles needs 211 px to fill 900 px, within the stretch: it fills.
    const { boxes } = layoutTileRows([1, 1, 1, 1, 1, 2, 2.25], 900);
    const trailing = boxes.slice(5);
    expect(new Set(trailing.map((box) => box.top)).size).toBe(1);
    expect(trailing[0]!.height).toBeGreaterThan(TILE_ROW_HEIGHT);
    expect(trailing.at(-1)!.left + trailing.at(-1)!.width).toBe(900);
  });

  test("tile aspects are held between 3:5 and 5:2; no width or no images lays out nothing", () => {
    expect(tileAspect(1200, 300)).toBe(2.5);
    expect(tileAspect(300, 1200)).toBe(0.6);
    expect(tileAspect(800, 600)).toBeCloseTo(4 / 3);
    expect(layoutTileRows([1], 0)).toEqual({ boxes: [], height: 0 });
    expect(layoutTileRows([], 600)).toEqual({ boxes: [], height: 0 });
  });

  test("an image with no usable size (zero, negative or not finite) lays out as a square, one box per image", () => {
    // Zero by zero, a zero width, a zero height, and NaN or infinite sizes.
    const sizes: [number, number][] = [
      [0, 0],
      [0, 400],
      [400, 0],
      [Number.NaN, 300],
      [300, Number.NaN],
      [Number.POSITIVE_INFINITY, 300],
      [300, Number.POSITIVE_INFINITY],
      [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
    ];
    const aspects = sizes.map(([width, height]) => tileAspect(width, height));
    for (const aspect of aspects) expect(aspect).toBeGreaterThanOrEqual(0.6);
    expect(tileAspect(0, 0)).toBe(1);
    expect(tileAspect(0, 400)).toBe(1);
    expect(tileAspect(Number.POSITIVE_INFINITY, 300)).toBe(1);
    const { boxes, height } = layoutTileRows(aspects, 600);
    expect(boxes).toHaveLength(sizes.length);
    expect(Number.isFinite(height)).toBe(true);
    // Raw aspects the layout cannot use (NaN, infinite, zero, negative) stand as squares too.
    const raw = layoutTileRows([Number.NaN, Number.POSITIVE_INFINITY, 0, -1, 1], 600);
    expect(raw.boxes).toHaveLength(5);
    for (const box of raw.boxes) expect(Number.isFinite(box.width + box.height)).toBe(true);
    expect(layoutTileRows([1], Number.NaN)).toEqual({ boxes: [], height: 0 });
  });
});

describe("image viewer zoom", () => {
  const frame = { imageWidth: 400, imageHeight: 300, stageWidth: 600, stageHeight: 400 };

  test("the scale stays between fitted and the limit; float residue near 1 counts as fitted", () => {
    expect(clampScale(0.5)).toBe(1);
    expect(clampScale(1.002)).toBe(1);
    expect(clampScale(MAX_SCALE * 2)).toBe(MAX_SCALE);
    expect(clampScale(2)).toBe(2);
  });

  test("zooming around a point keeps the image detail under it in place", () => {
    const view = { x: 30, y: -10, scale: 2 };
    const anchor = { x: 120, y: 80 };
    const next = zoomAround(view, 3, anchor);
    // The image point under the anchor, before and after.
    const before = [(anchor.x - view.x) / view.scale, (anchor.y - view.y) / view.scale];
    const after = [(anchor.x - next.x) / next.scale, (anchor.y - next.y) / next.scale];
    expect(after[0]).toBeCloseTo(before[0]!);
    expect(after[1]).toBeCloseTo(before[1]!);
    // Around the centre of a centred image, the image stays centred.
    expect(zoomAround(FITTED, 2)).toEqual({ x: 0, y: 0, scale: 2 });
  });

  test("a zoomed image pans only until its edge meets the stage's; a fitting axis stays centred", () => {
    // At 2x the image is 800 x 600 on a 600 x 400 stage: 100 px of reach across, 100 down.
    expect(keepOnStage({ x: 500, y: -500, scale: 2 }, frame)).toEqual({
      x: 100,
      y: -100,
      scale: 2,
    });
    expect(keepOnStage({ x: 40, y: 20, scale: 2 }, frame)).toEqual({ x: 40, y: 20, scale: 2 });
    // At 1.25x the image is 500 x 375: it fits both ways, so it stays centred.
    expect(keepOnStage({ x: 40, y: 20, scale: 1.25 }, frame)).toEqual({ x: 0, y: 0, scale: 1.25 });
    expect(keepOnStage({ x: 40, y: 20, scale: 1 }, frame)).toEqual(FITTED);
  });

  test("the wheel zooms in for a negative delta and caps what one event can do", () => {
    expect(wheelScale(1, -80)).toBeCloseTo(2);
    expect(wheelScale(2, 80)).toBeCloseTo(1);
    expect(wheelScale(1, -1000)).toBe(wheelScale(1, -100));
  });

  test("a swipe steps only when long enough and mostly sideways; steps wrap", () => {
    expect(swipeDirection(-80, 10)).toBe(1);
    expect(swipeDirection(80, -10)).toBe(-1);
    expect(swipeDirection(-30, 0)).toBe(0);
    expect(swipeDirection(-80, 60)).toBe(0);
    expect(wrapIndex(-1, 3)).toBe(2);
    expect(wrapIndex(3, 3)).toBe(0);
  });

  test("keys map to commands; a chord with a modifier is left alone", () => {
    const key = (name: string, modifier = {}) => ({
      key: name,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      ...modifier,
    });
    expect(
      ["ArrowLeft", "ArrowRight", "+", "=", "-", "_", "0"].map((k) => viewerCommand(key(k))),
    ).toEqual(["previous", "next", "zoom-in", "zoom-in", "zoom-out", "zoom-out", "fit"]);
    expect(viewerCommand(key("+", { ctrlKey: true }))).toBeUndefined();
    expect(viewerCommand(key("a"))).toBeUndefined();
  });
});
