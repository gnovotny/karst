import type { Meta, StoryObj } from "storybook-solidjs-vite";

import {
  Carousel,
  CarouselContent,
  CarouselIndicators,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
} from "./carousel";

const meta = { title: "Catalog/Carousel" } satisfies Meta;

export default meta;

const slide = (hue: number, label: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="hsl(${hue} 40% 82%)"/><text x="160" y="98" font-family="sans-serif" font-size="20" text-anchor="middle" fill="hsl(${hue} 40% 25%)">${label}</text></svg>`,
  )}`;

/** The photo shortcut: image slides with Previous (disabled at the first slide), dots and Next. */
export const Images: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-md p-8">
      <Carousel
        label="Product photos"
        images={[
          { src: slide(210, "Front"), alt: "Front view" },
          { src: slide(30, "Side"), alt: "Side view", caption: "Side view, matte finish" },
          { src: slide(140, "Back"), alt: "Back view" },
        ]}
      />
    </div>
  ),
};

/** Composed parts with card slides. */
export const Composed: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-md p-8">
      <Carousel label="Plans" loop>
        <CarouselContent>
          <CarouselItem class="basis-1/2">
            <div class="flex h-28 items-center justify-center rounded-xl border bg-card text-sm">
              Starter
            </div>
          </CarouselItem>
          <CarouselItem class="basis-1/2">
            <div class="flex h-28 items-center justify-center rounded-xl border bg-card text-sm">
              Team
            </div>
          </CarouselItem>
          <CarouselItem class="basis-1/2">
            <div class="flex h-28 items-center justify-center rounded-xl border bg-card text-sm">
              Business
            </div>
          </CarouselItem>
        </CarouselContent>
        <div class="mt-2 flex items-center justify-center gap-2">
          <CarouselPrevious />
          <CarouselIndicators />
          <CarouselNext />
        </div>
      </Carousel>
    </div>
  ),
};
