import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Image } from "./image";

const meta = { title: "Catalog/Image" } satisfies Meta;

export default meta;

const picture = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="hsl(210 40% 82%)"/><circle cx="110" cy="80" r="30" fill="hsl(210 40% 60%)"/></svg>`,
)}`;

/** Framed at 16:9 with a caption, unframed, and a failed load with its fallback. */
export const States: StoryObj<typeof meta> = {
  render: () => (
    <div class="grid max-w-3xl grid-cols-1 gap-6 p-8 sm:grid-cols-3">
      <Image src={picture} alt="Harbour at dawn" aspectRatio={16 / 9} caption="Harbour at dawn" />
      <Image src={picture} alt="Harbour, natural size" />
      <Image src="/missing-image.png" alt="Storefront" aspectRatio={16 / 9} />
    </div>
  ),
};
