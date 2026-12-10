// ImageGallery: image tiles placed in justified rows (image-gallery-layout.ts), and a full-window
// viewer that opens at the clicked tile. The gallery owns which image the viewer shows and at what
// zoom; the viewer is controlled and reports every change back. The viewer's bar names the image
// and its position and holds the zoom controls; its stage shows the image with the zoom applied
// as a CSS transform, steps with wrap-around, pans a zoomed image under a drag and steps on a
// sideways touch swipe over a fitted one. The zoom, swipe and key rules are in image-viewer-zoom.ts.
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import ChevronLeftIcon from "@lucide/solid/icons/chevron-left";
import ChevronRightIcon from "@lucide/solid/icons/chevron-right";
import MinusIcon from "@lucide/solid/icons/minus";
import PlusIcon from "@lucide/solid/icons/plus";
import XIcon from "@lucide/solid/icons/x";

import { cn } from "../lib/utils";
import { createImageSource } from "../stored-blob";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import type { CarouselImage } from "../ui/carousel";
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog";
import { IconButton } from "../ui/icon-button";
import type { ImageSource } from "../ui/image";
import { TILE_ROW_HEIGHT, layoutTileRows, tileAspect, type TileBox } from "./image-gallery-layout";
import {
  DOUBLE_CLICK_SCALE,
  FITTED,
  MAX_SCALE,
  SCALE_STEP,
  keepOnStage,
  swipeDirection,
  viewerCommand,
  wheelScale,
  wrapIndex,
  zoomAround,
  type ViewerCommand,
  type ViewerFrame,
  type ViewerZoom,
} from "./image-viewer-zoom";

type ImageGalleryProps = {
  readonly images: readonly CarouselImage[];
  /** Accessible name of the grid and the lightbox; default "Images". */
  readonly label?: string;
  readonly class?: string;
};

/** A move through the images: back one, none (the viewer just opened), or on one. */
type Step = -1 | 0 | 1;

/** The viewer's whole state: the image at `at`, the side it came in from, and its zoom. */
type Viewing = { readonly at: number; readonly entry: Step; readonly zoom: ViewerZoom };

/**
 * A pointer held on the stage. Over a zoomed image it pans from `start`; a touch or pen over a
 * fitted image is a possible swipe, judged when it lifts. A mouse over a fitted image is neither.
 */
type Hold =
  | { readonly kind: "pan"; readonly x: number; readonly y: number; readonly start: ViewerZoom }
  | { readonly kind: "swipe"; readonly x: number; readonly y: number };

/** A hold starts with the primary button, and never on one of the stage's own buttons. */
const startsHold = (event: PointerEvent): boolean =>
  event.button === 0 && !event.composedPath().some((node) => node instanceof HTMLButtonElement);

const px = (value: number): string => `${value}px`;

/** Identifies an image across reorders: its URL, or its blob value's ref. */
const sourceId = (src: ImageSource): string => (typeof src === "object" ? src.ref : src);

/**
 * Where a tile sits: its laid-out box, or, before the column has a measured width (server render,
 * first frame), in the flow at the row height and its own proportions.
 */
function tileStyle(box: TileBox | undefined, ratio: number): JSX.CSSProperties {
  if (box === undefined) return { width: px(ratio * TILE_ROW_HEIGHT), height: px(TILE_ROW_HEIGHT) };
  return { left: px(box.left), top: px(box.top), width: px(box.width), height: px(box.height) };
}

/** Reports `element`'s inner width now and on every resize; returns the function that stops it. */
function watchWidth(
  element: HTMLElement,
  report: (width: number) => void,
): (() => void) | undefined {
  if (typeof ResizeObserver === "undefined") return undefined;
  const watcher = new ResizeObserver(() => report(element.clientWidth));
  watcher.observe(element);
  report(element.clientWidth);
  return () => watcher.disconnect();
}

/** The CSS transform for a zoom: offset first, then scale about the image's centre. */
const transformFor = (zoom: ViewerZoom): string =>
  `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})`;

/** The entrance animation for an image arriving from `entry`'s side; a fresh open grows in. */
const ENTRANCES = ["slide-in-from-left-6", "zoom-in-95", "slide-in-from-right-6"] as const;
const entrance = (entry: Step): string => ENTRANCES[entry + 1]!;

/** A tile's image, cropped to the tile; nothing until its URL is known. */
const TilePicture = (props: {
  readonly url: string | undefined;
  readonly onSettle: (ok: boolean) => void;
  readonly onRatio: (ratio: number) => void;
}): JSX.Element => {
  const measured = (element: HTMLImageElement) => {
    props.onSettle(true);
    props.onRatio(tileAspect(element.naturalWidth, element.naturalHeight));
  };
  return (
    <Show when={props.url}>
      {(url) => (
        <img
          class="size-full object-cover transition-transform duration-200 ease-out group-hover:scale-104"
          alt=""
          draggable={false}
          decoding="async"
          src={url()}
          onError={() => props.onSettle(false)}
          onLoad={(event) => measured(event.currentTarget)}
        />
      )}
    </Show>
  );
};

/** One thumbnail: a button named by the image's alt, showing the image cropped to its box. */
const GalleryTile = (props: {
  readonly image: CarouselImage;
  readonly box: TileBox | undefined;
  readonly ratio: number;
  readonly onOpen: () => void;
  readonly onRatio: (ratio: number) => void;
  readonly onButton: (element: HTMLElement) => void;
}): JSX.Element => {
  const source = createImageSource(() => props.image.src);
  const loading = () => !source.loaded() && !source.failed();
  return (
    <li class={props.box ? "absolute" : "max-w-full"} style={tileStyle(props.box, props.ratio)}>
      <Button
        ref={props.onButton}
        variant="ghost"
        aria-label={props.image.alt}
        class={cn(
          "group size-full cursor-zoom-in overflow-hidden bg-muted p-0",
          loading() && "animate-pulse",
        )}
        onClick={() => props.onOpen()}
      >
        {source.failed() ? (
          <span class="whitespace-normal px-2 text-xs text-muted-foreground">
            {props.image.alt}
          </span>
        ) : (
          <TilePicture url={source.url()} onSettle={source.settle} onRatio={props.onRatio} />
        )}
      </Button>
    </li>
  );
};

/** A ghost icon button in the viewer's bar. */
const BarButton = (props: {
  readonly label: string;
  readonly disabled?: boolean;
  readonly onClick: () => void;
  readonly children: JSX.Element;
}): JSX.Element => (
  <IconButton label={props.label} variant="ghost" disabled={props.disabled} onClick={props.onClick}>
    {props.children}
  </IconButton>
);

/** A round arrow at one side of the stage that steps toward that side; hidden on narrow screens. */
const SideArrow = (props: { readonly toward: -1 | 1; readonly onStep: (toward: Step) => void }) => {
  const back = () => props.toward < 0;
  return (
    <IconButton
      size="icon"
      variant="secondary"
      label={back() ? "Previous image" : "Next image"}
      class={cn(
        "absolute top-1/2 -translate-y-1/2 rounded-full max-sm:hidden",
        back() ? "left-5" : "right-5",
      )}
      onClick={() => props.onStep(props.toward)}
    >
      {back() ? <ChevronLeftIcon /> : <ChevronRightIcon />}
    </IconButton>
  );
};

/**
 * The viewer's top bar: the image's name and, with more than one image, its position (announced
 * as it changes), then zoom out, the zoom level (a button that fits the image), zoom in and close.
 */
const ViewerBar = (props: {
  readonly title: string | undefined;
  readonly position: string | undefined;
  readonly percent: string;
  readonly canZoomOut: boolean;
  readonly canZoomIn: boolean;
  readonly onCommand: (command: ViewerCommand) => void;
  readonly onClose: () => void;
}): JSX.Element => (
  <header class="flex min-w-0 items-center justify-between gap-3 px-4 py-3">
    <p class="flex min-w-0 items-baseline gap-2">
      <span class="truncate font-medium">{props.title}</span>
      <Show when={props.position}>
        {(text) => (
          <span aria-live="polite" class="shrink-0 text-sm tabular-nums text-muted-foreground">
            {text()}
          </span>
        )}
      </Show>
    </p>
    <div class="flex shrink-0 items-center gap-1">
      <BarButton
        label="Zoom out"
        disabled={!props.canZoomOut}
        onClick={() => props.onCommand("zoom-out")}
      >
        <MinusIcon />
      </BarButton>
      <Button
        size="sm"
        variant="ghost"
        disabled={!props.canZoomOut}
        aria-label={`Reset zoom (${props.percent})`}
        class="min-w-14 tabular-nums"
        onClick={() => props.onCommand("fit")}
      >
        {props.percent}
      </Button>
      <BarButton
        label="Zoom in"
        disabled={!props.canZoomIn}
        onClick={() => props.onCommand("zoom-in")}
      >
        <PlusIcon />
      </BarButton>
      <BarButton label="Close" onClick={props.onClose}>
        <XIcon />
      </BarButton>
    </div>
  </header>
);

/** The full-window viewer over `images`, showing `viewing`; `onChange(undefined)` closes it. */
const GalleryViewer = (props: {
  readonly images: readonly CarouselImage[];
  readonly label: string;
  readonly viewing: Viewing | undefined;
  readonly onChange: (next: Viewing | undefined) => void;
  /** The element to focus after the viewer closes, if any. */
  readonly focusOnClose: () => HTMLElement | undefined;
}): JSX.Element => {
  const total = () => props.images.length;
  const image = () => (props.viewing ? props.images[props.viewing.at] : undefined);
  const zoom = () => props.viewing?.zoom ?? FITTED;
  const zoomed = () => zoom().scale > 1;
  const percent = () => `${Math.round(zoom().scale * 100)}%`;
  // Follows the shown image: after a step the new URL counts as loading until it settles.
  const source = createImageSource(() => image()?.src ?? "");
  const [grabbing, setGrabbing] = createSignal(false);
  let stage: HTMLDivElement | undefined;
  let picture: HTMLImageElement | undefined;
  let hold: Hold | undefined;

  const close = () => props.onChange(undefined);
  const go = (toward: Step) => {
    const now = props.viewing;
    if (now === undefined || total() < 2) return;
    props.onChange({ at: wrapIndex(now.at + toward, total()), entry: toward, zoom: FITTED });
  };
  const setZoom = (next: ViewerZoom) => {
    const now = props.viewing;
    if (now !== undefined) props.onChange({ ...now, zoom: next });
  };
  /** The rendered image and stage sizes, or nothing before both exist. */
  const frame = (): ViewerFrame | undefined =>
    picture && stage
      ? {
          imageWidth: picture.offsetWidth,
          imageHeight: picture.offsetHeight,
          stageWidth: stage.clientWidth,
          stageHeight: stage.clientHeight,
        }
      : undefined;
  /** Applies `view`, held on the stage; a fitted view, or one with nothing measured, centres. */
  const settleZoom = (view: ViewerZoom) => {
    const sizes = frame();
    setZoom(sizes !== undefined && view.scale > 1 ? keepOnStage(view, sizes) : FITTED);
  };
  /** Scales about `anchor` (a point from the stage's centre; the centre when absent). */
  const scaleTo = (scale: number, anchor?: { x: number; y: number }) =>
    settleZoom(zoomAround(zoom(), scale, anchor));
  /** An event's position measured from the stage's centre. */
  const fromCentre = (event: MouseEvent): { x: number; y: number } => {
    if (stage === undefined) return { x: 0, y: 0 };
    const { left, top, width, height } = stage.getBoundingClientRect();
    return { x: event.clientX - left - width / 2, y: event.clientY - top - height / 2 };
  };
  const perform = (command: ViewerCommand) => {
    switch (command) {
      case "previous":
        return go(-1);
      case "next":
        return go(1);
      case "zoom-in":
        return scaleTo(zoom().scale * SCALE_STEP);
      case "zoom-out":
        return scaleTo(zoom().scale / SCALE_STEP);
      case "fit":
        return setZoom(FITTED);
    }
  };

  // Escape and the dialog's own dismissal ask to close.
  const dialogOpenChange = (open: boolean) => {
    if (open === false) close();
  };
  const release = () => {
    hold = undefined;
    setGrabbing(false);
  };
  const grab = (event: PointerEvent & { currentTarget: HTMLDivElement }) => {
    if (!startsHold(event)) return;
    const x = event.clientX;
    const y = event.clientY;
    if (zoomed()) {
      hold = { kind: "pan", x, y, start: zoom() };
      event.currentTarget.setPointerCapture(event.pointerId);
      setGrabbing(true);
    } else {
      hold = event.pointerType === "mouse" ? undefined : { kind: "swipe", x, y };
    }
  };
  const drag = (event: PointerEvent) => {
    if (hold?.kind !== "pan") return;
    const { start } = hold;
    settleZoom({
      scale: start.scale,
      x: start.x + (event.clientX - hold.x),
      y: start.y + (event.clientY - hold.y),
    });
  };
  const lift = (event: PointerEvent) => {
    const ended = hold;
    release();
    if (ended?.kind !== "swipe") return;
    const toward = swipeDirection(event.clientX - ended.x, event.clientY - ended.y);
    if (toward !== 0) go(toward);
  };

  return (
    <Dialog open={props.viewing !== undefined} onOpenChange={dialogOpenChange}>
      <DialogContent
        class="fixed inset-0 grid max-h-none max-w-none grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden rounded-none bg-background/92 p-0 ring-0 dark:shadow-none"
        showCloseButton={false}
        onKeyDown={(event: KeyboardEvent) => {
          const command = viewerCommand(event);
          if (command === undefined) return;
          event.preventDefault();
          perform(command);
        }}
        // Focus goes to the panel: its first button, zoom out, starts disabled and cannot hold focus.
        onOpenAutoFocus={(event: Event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
        onCloseAutoFocus={(event: Event) => {
          const target = props.focusOnClose();
          if (target === undefined || !target.isConnected) return;
          event.preventDefault();
          target.focus({ preventScroll: true });
        }}
      >
        <DialogTitle class="sr-only">{props.label}</DialogTitle>
        <ViewerBar
          title={image()?.alt}
          position={total() > 1 ? `${(props.viewing?.at ?? 0) + 1} of ${total()}` : undefined}
          percent={percent()}
          canZoomOut={zoomed()}
          canZoomIn={zoom().scale < MAX_SCALE && source.loaded()}
          onCommand={perform}
          onClose={close}
        />
        <div
          class="relative grid min-h-0 touch-none place-items-center overflow-hidden px-3 pb-3 sm:px-20"
          ref={(element) => {
            stage = element;
          }}
          // A click on the stage beside a fitted image closes the viewer.
          onClick={(event) => event.target === event.currentTarget && !zoomed() && close()}
          // Ctrl or Meta with the wheel zooms about the pointer; trackpad pinches arrive this way too.
          onWheel={(event) => {
            if (!(event.ctrlKey || event.metaKey) || !source.loaded()) return;
            event.preventDefault();
            scaleTo(wheelScale(zoom().scale, event.deltaY), fromCentre(event));
          }}
          onPointerDown={grab}
          onPointerMove={drag}
          onPointerUp={lift}
          onPointerCancel={release}
        >
          <Show when={image()} keyed>
            {(shown) => (
              <Show
                when={!source.failed()}
                fallback={
                  <Alert class="w-auto max-w-sm">
                    <AlertTitle>Image unavailable</AlertTitle>
                    <AlertDescription>{shown.alt}</AlertDescription>
                  </Alert>
                }
              >
                <figure
                  class={cn(
                    "flex flex-col items-center gap-2 animate-in fade-in-0 duration-180 ease-out",
                    entrance(props.viewing?.entry ?? 0),
                  )}
                >
                  <Show when={source.url()}>
                    {(url) => (
                      <img
                        ref={(element) => (picture = element)}
                        class={cn(
                          "block max-h-[calc(100dvh-7rem)] max-w-[calc(100vw-1.5rem)] select-none rounded-md object-contain sm:max-w-[calc(100vw-10rem)]",
                          grabbing()
                            ? "cursor-grabbing"
                            : zoomed()
                              ? "cursor-grab"
                              : "cursor-zoom-in",
                          !grabbing() && "transition-[opacity,transform] duration-180 ease-out",
                          !source.loaded() && "opacity-0",
                        )}
                        style={{ transform: transformFor(zoom()) }}
                        alt={shown.alt}
                        draggable={false}
                        src={url()}
                        onError={() => source.settle(false)}
                        onLoad={() => source.settle(true)}
                        // A double-click zooms a fitted image in about the pointer and fits a zoomed one.
                        onDblClick={(event) =>
                          zoomed()
                            ? setZoom(FITTED)
                            : scaleTo(DOUBLE_CLICK_SCALE, fromCentre(event))
                        }
                      />
                    )}
                  </Show>
                  <Show when={shown.caption !== undefined}>
                    <figcaption class="text-sm text-muted-foreground">{shown.caption}</figcaption>
                  </Show>
                </figure>
              </Show>
            )}
          </Show>
          <Show when={total() > 1}>
            <SideArrow toward={-1} onStep={go} />
            <SideArrow toward={1} onStep={go} />
          </Show>
        </div>
      </DialogContent>
    </Dialog>
  );
};

/** Thumbnails in justified rows that keep each image's proportions; a click opens the viewer. */
const ImageGallery = (props: ImageGalleryProps): JSX.Element => {
  const name = () => props.label ?? "Images";
  const [viewing, setViewing] = createSignal<Viewing>();
  // Proportions by image source, so a tile keeps its own when images are added or removed
  // around it. An image not yet loaded is square.
  const [ratios, setRatios] = createSignal<ReadonlyMap<string, number>>(new Map());
  const [columnWidth, setColumnWidth] = createSignal(0);
  const ratioOf = (image: CarouselImage) => ratios().get(sourceId(image.src)) ?? 1;
  const placement = createMemo(() => layoutTileRows(props.images.map(ratioOf), columnWidth()));
  // Each tile's button, so closing the viewer can focus the tile of the image it showed last.
  const tileButtons = new WeakMap<CarouselImage, HTMLElement>();
  let lastAt = 0;
  let column: HTMLUListElement | undefined;

  onSettled(() => (column === undefined ? undefined : watchWidth(column, setColumnWidth)));

  const change = (next: Viewing | undefined) => {
    if (next !== undefined) lastAt = next.at;
    setViewing(next);
  };
  const remember = (image: CarouselImage, ratio: number) =>
    setRatios((known) => new Map(known).set(sourceId(image.src), ratio));
  const columnHeight = () => placement().height;

  return (
    <>
      <ul
        ref={(element) => (column = element)}
        aria-label={name()}
        class={cn("relative flex flex-wrap gap-2", props.class)}
        style={columnHeight() > 0 ? { height: px(columnHeight()) } : undefined}
      >
        <For each={props.images}>
          {(image, index) => (
            <GalleryTile
              image={image}
              box={placement().boxes[index()]}
              ratio={ratioOf(image)}
              onOpen={() => change({ at: index(), entry: 0, zoom: FITTED })}
              onRatio={(ratio) => remember(image, ratio)}
              onButton={(element) => tileButtons.set(image, element)}
            />
          )}
        </For>
      </ul>
      <GalleryViewer
        images={props.images}
        label={name()}
        viewing={viewing()}
        onChange={change}
        focusOnClose={() => {
          const image = props.images[lastAt];
          return image === undefined ? undefined : tileButtons.get(image);
        }}
      />
    </>
  );
};

export { ImageGallery };
export type { ImageGalleryProps };
