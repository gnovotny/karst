import type { Meta, StoryObj } from "storybook-solidjs-vite";
import * as RatingPrimitive from "@kobalte/core/rating";

import { Rating } from "./rating";
import { RatingStars } from "./rating-impl";

const meta = { title: "Catalog/Rating" } satisfies Meta;

export default meta;

/** Read-only ratings at 0, 2.5 and 5; the interactive star row FormRating renders, and a disabled one. */
export const States: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex flex-col gap-4 p-6">
      <Rating value={0} />
      <Rating value={2.5} />
      <Rating value={5} max={5} />
      <RatingPrimitive.Root defaultValue={3} aria-label="Your rating">
        <RatingStars max={5} value={3} />
      </RatingPrimitive.Root>
      <RatingPrimitive.Root defaultValue={2} disabled aria-label="Locked rating">
        <RatingStars max={5} value={2} disabled />
      </RatingPrimitive.Root>
    </div>
  ),
};
