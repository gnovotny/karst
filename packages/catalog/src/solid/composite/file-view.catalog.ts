import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    FileView: {
      description:
        "Displays an attached blob as an image or a download chip after a storage metadata read.",
      guidance:
        "Pass the whole blob value from a blob field, never a storage URL. Null values render nothing. While the metadata read is pending a skeleton line shows after a short grace. Admitted images show as a small 40 px thumbnail (size-10, cropped to fill) linked to the full file in a new tab; class on FileView sizes the image thumbnail only (such as size-24 for a detail page) and does not change the download chip, skeleton or badge; other files show as a download chip with a type icon, the record-owned name and the size in binary units (512 B, 12 KB, 1.2 MB). Refusals show a File unavailable badge with their code. Auth-on browser display is unavailable until identity transport exists.",
      relatedExports: ["ConfirmedUpload", "DetailList", "DataTable", "Image"],
      section: "Data display",
    },
  },
});
