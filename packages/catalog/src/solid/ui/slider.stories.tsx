import type { Meta, StoryObj } from "storybook-solidjs-vite";

import {
  Slider,
  SliderFill,
  SliderLabel,
  SliderThumb,
  SliderTrack,
  SliderValueLabel,
} from "./slider";

const meta = { title: "Catalog/Slider" } satisfies Meta;

export default meta;

/** A labelled slider with its value, an unlabelled one, a range and a disabled one, on the page and on a card. */
export const States: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex flex-wrap gap-8 p-6">
      {(["page", "card"] as const).map((surface) => (
        <div
          class={
            surface === "card"
              ? "flex w-72 flex-col gap-6 rounded-xl border bg-card p-4"
              : "flex w-72 flex-col gap-6"
          }
        >
          <Slider defaultValue={[40]} getValueLabel={(params) => `${params.values[0]}%`}>
            <div class="flex w-full justify-between">
              <SliderLabel>Volume ({surface})</SliderLabel>
              <SliderValueLabel />
            </div>
            <SliderTrack>
              <SliderFill />
              <SliderThumb />
            </SliderTrack>
          </Slider>
          <Slider defaultValue={[70]}>
            <SliderTrack>
              <SliderFill />
              <SliderThumb aria-label={`Brightness (${surface})`} />
            </SliderTrack>
          </Slider>
          <Slider defaultValue={[20, 60]}>
            <SliderTrack>
              <SliderFill />
              <SliderThumb aria-label={`Minimum price (${surface})`} />
              <SliderThumb aria-label={`Maximum price (${surface})`} />
            </SliderTrack>
          </Slider>
          <Slider defaultValue={[30]} disabled>
            <div class="flex w-full justify-between">
              <SliderLabel>Locked ({surface})</SliderLabel>
              <SliderValueLabel />
            </div>
            <SliderTrack>
              <SliderFill />
              <SliderThumb />
            </SliderTrack>
          </Slider>
        </div>
      ))}
    </div>
  ),
};
