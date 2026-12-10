import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Image: {
      description:
        "One image from a blob value or URL, with a fallback while it loads or fails, optionally captioned.",
      guidance:
        "Pass src, either the whole blob value from a blob field or a URL string, and alt. A blob value is read through storage as FileView reads it; a refused read shows alt with the refusal code. The fallback pulses while the image loads and shows alt when it fails. Third-party images without a Cross-Origin-Resource-Policy header fail in karstbox on Safari and show the fallback. caption renders a figure with a figcaption below the image. aspectRatio (width divided by height) fixes the frame at full container width and fit, cover by default or contain, fills it; without aspectRatio the image keeps its natural size up to the container width. FileView shows attachments that may be documents.",
      relatedExports: ["FileView", "ImageGallery", "Carousel", "AspectRatio"],
      section: "Data display",
    },
  },
});
