import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { ImageGallery } from "./image-gallery";

const meta = { title: "Catalog/Composite/ImageGallery" } satisfies Meta;

export default meta;

// Generated pictures in several proportions, so the story needs no network.
const picture = (sky: string, hill: string, width = 160, height = 120) =>
  `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 120" width="${width}" height="${height}" preserveAspectRatio="none"><rect width="160" height="120" fill="${sky}"/><circle cx="120" cy="32" r="14" fill="#f4d58d"/><path d="M0 120 L50 60 L90 100 L120 70 L160 120 Z" fill="${hill}"/></svg>`,
  )}`;

const IMAGES = [
  { src: picture("#a7c7e7", "#4f7d5c", 960, 540), alt: "Hills under a blue sky" },
  {
    src: picture("#f2c6a0", "#8c5a3c", 600, 800),
    alt: "Desert at dusk",
    caption: "Dusk, Wadi Rum",
  },
  { src: picture("#c8d6e5", "#576574", 1200, 400), alt: "Grey mountains" },
  { src: picture("#d5e8d4", "#2e6b3f", 640, 640), alt: "Green valley" },
  { src: picture("#e8d5f0", "#6d4c7d", 800, 600), alt: "Purple ridge" },
];
// Not an image: the browser fails to decode it, with no request.
const BROKEN = { src: "data:image/png;base64,AAAA", alt: "Harbor at night" };

const openTile = (canvas: HTMLElement, index: number) =>
  new Promise<void>((resolve) =>
    setTimeout(() => {
      canvas.querySelectorAll<HTMLButtonElement>("li > button")[index]?.click();
      resolve();
    }, 50),
  );

/** Justified rows that keep each picture's proportions; a click opens the viewer. */
export const Landscapes: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-3xl p-6">
      <ImageGallery images={IMAGES} label="Landscapes" />
    </div>
  ),
};

/** The viewer open on the second picture: its alt, "2 of 5", zoom controls and its caption. */
export const Viewer: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-3xl p-6">
      <ImageGallery images={IMAGES} label="Landscapes" />
    </div>
  ),
  play: ({ canvasElement }) => openTile(canvasElement, 1),
};

/** A picture that fails: its tile shows the alt text and the viewer an alert. */
export const Failed: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-3xl p-6">
      <ImageGallery images={[IMAGES[0]!, BROKEN, IMAGES[3]!]} label="Harbor" />
    </div>
  ),
  play: ({ canvasElement }) => openTile(canvasElement, 1),
};
