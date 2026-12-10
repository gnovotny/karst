import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    ImageGallery: {
      description:
        "Image thumbnails in justified rows that open in a full-window viewer with a counter and zoom.",
      guidance:
        'Pass images, each { src, alt, caption? } with src a blob value or URL as for Image. Thumbnails are buttons named by alt, laid out in rows about 180 px high that fill the width and keep each image\'s proportions (square until it loads); a thumbnail that fails shows its alt text. A click opens a full-window modal viewer at that image: its alt and an "N of M" counter on top, its caption under it, and previous and next buttons, the arrow keys and a sideways swipe step through every image, wrapping around. Zoom out, a percentage button that resets to the fitted size, and zoom in (also the + - and 0 keys, a double-click, or Ctrl with the wheel); a drag moves a zoomed image. An image that fails to load shows an "Image unavailable" alert. Escape, the close button or a click beside the image closes it and returns focus to the shown image\'s thumbnail. label names the gallery and the viewer (default "Images").',
      relatedExports: ["Image", "Carousel", "Dialog"],
      section: "Data display",
    },
  },
});
