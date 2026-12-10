import type { JSX } from "@solidjs/web";
import type { Accessor, Component } from "solid-js";
import {
  createContext,
  createEffect,
  createSignal,
  For,
  Repeat,
  Show,
  omit,
  useContext,
} from "solid-js";

import { createEmblaCarousel } from "../lib/embla-carousel";
import { cn } from "../lib/utils";
import { IconButton, type IconButtonProps } from "./icon-button";
import { Image, type ImageSource } from "./image";
import type { LayoutProps } from "./layout-props";

type CarouselImage = {
  readonly src: ImageSource;
  readonly alt: string;
  readonly caption?: JSX.Element;
};

type CarouselScope = {
  readonly viewport: (node: HTMLElement) => void;
  readonly selected: Accessor<number>;
  readonly snapCount: Accessor<number>;
  readonly slides: Accessor<readonly HTMLElement[]>;
  readonly canScrollPrev: Accessor<boolean>;
  readonly canScrollNext: Accessor<boolean>;
  readonly scrollPrev: () => void;
  readonly scrollNext: () => void;
  readonly scrollTo: (index: number) => void;
};

const CarouselContext = createContext<CarouselScope>();

function useCarousel(part: string): CarouselScope {
  const scope = useContext(CarouselContext);
  if (scope === undefined) throw new Error(`${part} must be placed inside Carousel`);
  return scope;
}

type CarouselBaseProps = Omit<LayoutProps<"div">, "children"> & {
  /** Accessible name of the carousel region; default "Carousel". */
  readonly label?: string;
  /** Wraps from the last slide to the first and back. */
  readonly loop?: boolean;
  /** Slide shown first; read once at mount. */
  readonly startIndex?: number;
};

type CarouselProps = CarouselBaseProps &
  (
    | {
        readonly children: JSX.Element;
        readonly images?: undefined;
        readonly aspectRatio?: undefined;
        readonly fit?: undefined;
      }
    | {
        /** Photo shortcut: one Image slide per entry, with previous, indicator and next controls. */
        readonly images: readonly CarouselImage[];
        readonly children?: undefined;
        /** Width divided by height of every image slide; default 16/9. */
        readonly aspectRatio?: number;
        readonly fit?: "cover" | "contain";
      }
  );

const isTextEntry = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  target.closest("input, textarea, select, [contenteditable='true']") !== null;

const Carousel: Component<CarouselProps> = (props) => {
  const others = omit(
    props,
    "label",
    "loop",
    "startIndex",
    "images",
    "aspectRatio",
    "fit",
    "class",
    "children",
    "onKeyDown",
  );
  const [viewport, api] = createEmblaCarousel(
    () => ({ align: "start", loop: props.loop ?? false }),
    () => props.startIndex ?? 0,
  );
  const [selected, setSelected] = createSignal(0);
  const [snapCount, setSnapCount] = createSignal(0);
  const [slides, setSlides] = createSignal<readonly HTMLElement[]>([]);
  const [canScrollPrev, setCanScrollPrev] = createSignal(false);
  const [canScrollNext, setCanScrollNext] = createSignal(false);
  createEffect(api, (instance) => {
    if (instance === undefined) return;
    const sync = () => {
      setSelected(instance.selectedScrollSnap());
      setSnapCount(instance.scrollSnapList().length);
      setSlides(instance.slideNodes());
      setCanScrollPrev(instance.canScrollPrev());
      setCanScrollNext(instance.canScrollNext());
    };
    sync();
    instance.on("select", sync).on("reInit", sync);
    return () => {
      instance.off("select", sync).off("reInit", sync);
    };
  });
  const scope: CarouselScope = {
    viewport,
    selected,
    snapCount,
    slides,
    canScrollPrev,
    canScrollNext,
    scrollPrev: () => api()?.scrollPrev(),
    scrollNext: () => api()?.scrollNext(),
    scrollTo: (index) => api()?.scrollTo(index),
  };
  type KeyEvent = Parameters<JSX.EventHandler<HTMLDivElement, KeyboardEvent>>[0];
  const onKeyDown = (event: KeyEvent) => {
    const authored = props.onKeyDown;
    if (typeof authored === "function") authored(event);
    else if (authored !== undefined) authored[0](authored[1], event);
    if (event.defaultPrevented || isTextEntry(event.target)) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      scope.scrollPrev();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      scope.scrollNext();
    }
  };
  return (
    <CarouselContext value={scope}>
      <div
        role="region"
        aria-roledescription="carousel"
        aria-label={props.label ?? "Carousel"}
        class={cn("relative", props.class)}
        onKeyDown={onKeyDown}
        {...others}
      >
        <Show when={props.images} fallback={props.children}>
          {(images) => (
            <>
              <CarouselContent>
                <For each={images()}>
                  {(image) => (
                    <CarouselItem>
                      <Image
                        src={image.src}
                        alt={image.alt}
                        caption={image.caption}
                        aspectRatio={props.aspectRatio ?? 16 / 9}
                        fit={props.fit}
                      />
                    </CarouselItem>
                  )}
                </For>
              </CarouselContent>
              <div class="mt-2 flex items-center justify-center gap-2">
                <CarouselPrevious />
                <CarouselIndicators />
                <CarouselNext />
              </div>
            </>
          )}
        </Show>
      </div>
    </CarouselContext>
  );
};

/** The clipped viewport and its sliding track of CarouselItems. */
const CarouselContent: Component<LayoutProps<"div">> = (props) => {
  const scope = useCarousel("CarouselContent");
  const others = omit(props, "class");
  return (
    <div ref={scope.viewport} class="overflow-hidden">
      <div class={cn("-ml-4 flex", props.class)} {...others} />
    </div>
  );
};

/** One slide; holds any content. */
const CarouselItem: Component<LayoutProps<"div"> & { readonly "aria-label"?: string }> = (
  props,
) => {
  const scope = useCarousel("CarouselItem");
  const others = omit(props, "class", "aria-label");
  let node: HTMLDivElement | undefined;
  const position = () => {
    const slides = scope.slides();
    const index = node === undefined ? -1 : slides.indexOf(node);
    return index < 0 ? undefined : `${index + 1} of ${slides.length}`;
  };
  return (
    <div
      ref={(element) => {
        node = element;
      }}
      role="group"
      aria-roledescription="slide"
      aria-label={props["aria-label"] ?? position()}
      class={cn("min-w-0 shrink-0 grow-0 basis-full pl-4", props.class)}
      {...others}
    />
  );
};

type CarouselButtonProps = Omit<IconButtonProps, "children" | "onClick" | "disabled" | "label">;

const arrow = (path: string) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    class="size-4"
    aria-hidden="true"
  >
    <path d="M5 12l14 0" />
    <path d={path} />
  </svg>
);

/** Scrolls to the previous snap; aria-disabled (still focusable) at the first one unless the carousel loops. */
const CarouselPrevious: Component<CarouselButtonProps> = (props) => {
  const scope = useCarousel("CarouselPrevious");
  const others = omit(props, "class", "variant");
  return (
    <IconButton
      variant={props.variant ?? "outline"}
      class={cn(
        "rounded-full aria-disabled:cursor-not-allowed aria-disabled:opacity-42",
        props.class,
      )}
      label="Previous slide"
      aria-disabled={scope.canScrollPrev() ? undefined : "true"}
      onClick={() => {
        if (scope.canScrollPrev()) scope.scrollPrev();
      }}
      {...others}
    >
      {arrow("M5 12l6 6M5 12l6 -6")}
    </IconButton>
  );
};

/** Scrolls to the next snap; aria-disabled (still focusable) at the last one unless the carousel loops. */
const CarouselNext: Component<CarouselButtonProps> = (props) => {
  const scope = useCarousel("CarouselNext");
  const others = omit(props, "class", "variant");
  return (
    <IconButton
      variant={props.variant ?? "outline"}
      class={cn(
        "rounded-full aria-disabled:cursor-not-allowed aria-disabled:opacity-42",
        props.class,
      )}
      label="Next slide"
      aria-disabled={scope.canScrollNext() ? undefined : "true"}
      onClick={() => {
        if (scope.canScrollNext()) scope.scrollNext();
      }}
      {...others}
    >
      {arrow("M13 18l6 -6M13 6l6 6")}
    </IconButton>
  );
};

/** One button per snap; the selected one has aria-current. */
const CarouselIndicators: Component<Omit<LayoutProps<"div">, "children">> = (props) => {
  const scope = useCarousel("CarouselIndicators");
  const others = omit(props, "class");
  return (
    <div class={cn("flex items-center gap-1", props.class)} {...others}>
      <Repeat count={scope.snapCount()}>
        {(index) => (
          <button
            type="button"
            aria-label={`Go to slide ${index + 1}`}
            aria-current={scope.selected() === index ? "true" : undefined}
            class={cn(
              "size-2 rounded-full focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
              scope.selected() === index
                ? "bg-primary"
                : "bg-muted-foreground/40 hover:bg-muted-foreground/70",
            )}
            onClick={() => scope.scrollTo(index)}
          />
        )}
      </Repeat>
    </div>
  );
};

export {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselPrevious,
  CarouselNext,
  CarouselIndicators,
};
export type { CarouselImage, CarouselProps };
