import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Carousel: {
      description: "Root of a slide carousel: a labeled region that owns the selected slide.",
      guidance:
        'Compose CarouselContent with CarouselItems and the control parts inside, or pass images, each { src, alt, caption? } as for Image, for a photo carousel with its controls built in; images and children are exclusive. label names the region (default "Carousel") and loop wraps at the ends. startIndex selects the first slide at mount; later changes are ignored. With images, aspectRatio (default 16/9) and fit apply to every slide. The Left and Right arrow keys move between slides while focus is inside the carousel, except in a text input or when a control in a slide already handled the key with preventDefault. An onKeyDown on Carousel runs first and can call preventDefault to keep the carousel still.',
    },
    CarouselContent: {
      description: "Clipped viewport and track holding the slides.",
      guidance:
        "Place inside Carousel with CarouselItems as its direct children. Slides move by swipe or drag as well as by the controls.",
    },
    CarouselItem: {
      description: "One slide; holds any content.",
      guidance:
        'Place inside CarouselContent. A slide fills the viewport width; a basis-* class such as basis-1/3 shows several at once. Each slide is a group named "n of m" unless aria-label is given.',
    },
    CarouselPrevious: {
      description: "Button that scrolls to the previous slide.",
      guidance:
        'Place inside Carousel. At the first slide it is aria-disabled and does nothing, unless the carousel loops; it stays focusable. It is named "Previous slide".',
    },
    CarouselNext: {
      description: "Button that scrolls to the next slide.",
      guidance:
        'Place inside Carousel. At the last slide it is aria-disabled and does nothing, unless the carousel loops; it stays focusable. It is named "Next slide".',
    },
    CarouselIndicators: {
      description: "Row of dot buttons, one per scroll position.",
      guidance:
        "Place inside Carousel. A dot scrolls to its position and the selected dot has aria-current. With several slides per view there is one dot per scroll position, not per slide.",
    },
  },
  family: {
    id: "family/carousel",
    title: "Carousel",
    root: "Carousel",
    members: [
      { exportName: "Carousel" },
      { exportName: "CarouselContent", ancestors: ["Carousel"] },
      { exportName: "CarouselItem", ancestors: ["Carousel", "CarouselContent"] },
      { exportName: "CarouselPrevious", ancestors: ["Carousel"] },
      { exportName: "CarouselNext", ancestors: ["Carousel"] },
      { exportName: "CarouselIndicators", ancestors: ["Carousel"] },
    ],
    description: "Slide carousel composed from a root, content, slides and controls.",
    guidance:
      "Carousel owns the selected slide. CarouselContent holds the CarouselItems; CarouselPrevious, CarouselNext and CarouselIndicators go anywhere inside Carousel, commonly in a row below the content. Carousel's images prop builds that whole composition for photos.",
    section: "Data display",
  },
  example: `import { Carousel, CarouselContent, CarouselIndicators, CarouselItem, CarouselNext, CarouselPrevious } from "karst/catalog";

export function CarouselExample() {
  return (
    <Carousel label="Plans">
      <CarouselContent>
        <CarouselItem><div class="rounded-md border p-6">Starter</div></CarouselItem>
        <CarouselItem><div class="rounded-md border p-6">Team</div></CarouselItem>
        <CarouselItem><div class="rounded-md border p-6">Enterprise</div></CarouselItem>
      </CarouselContent>
      <div class="mt-2 flex items-center justify-center gap-2">
        <CarouselPrevious />
        <CarouselIndicators />
        <CarouselNext />
      </div>
    </Carousel>
  );
}
`,
  probe: { text: "Starter" },
});
