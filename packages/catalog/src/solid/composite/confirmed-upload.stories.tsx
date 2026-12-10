import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { ConfirmedUpload } from "./confirmed-upload";

const meta = { title: "Catalog/Composite/ConfirmedUpload" } satisfies Meta;

export default meta;

/** Opens the dialog, then picks `file` on its input when one is given. */
const openOnMount = (label: string, file?: File) => {
  setTimeout(() => {
    [...document.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === label)
      ?.click();
    if (file === undefined) return;
    setTimeout(() => {
      const input = document.querySelector<HTMLInputElement>('input[type="file"]');
      if (input === null) return;
      const transfer = new DataTransfer();
      transfer.items.add(file);
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }, 100);
  }, 50);
};

// The grant never resolves here: the confirmation is the story, not the upload.
const props = {
  label: "Upload photo",
  confirmation: "The photo is attached to Monstera and replaces the current one.",
  accept: "image/png,image/jpeg",
  grant: () => new Promise<string>(() => {}),
  attach: async () => {},
};

/** The upload button at rest. */
export const Default: StoryObj<typeof meta> = {
  render: () => (
    <div class="p-8">
      <ConfirmedUpload {...props} />
    </div>
  ),
};

/** The drop zone before a file is chosen: Confirm stays disabled. */
export const NoFile: StoryObj<typeof meta> = {
  render: () => {
    openOnMount(props.label);
    return (
      <div class="p-8">
        <ConfirmedUpload {...props} />
      </div>
    );
  },
};

/** A chosen file as a chip with its type, size and Remove. */
export const FileChosen: StoryObj<typeof meta> = {
  render: () => {
    openOnMount(
      props.label,
      new File([new Uint8Array(48_213)], "monstera.jpg", { type: "image/jpeg" }),
    );
    return (
      <div class="p-8">
        <ConfirmedUpload {...props} />
      </div>
    );
  },
};

/** A file dragged over the drop zone: it tints and its border takes the ring colour. */
export const Dropping: StoryObj<typeof meta> = {
  render: () => {
    openOnMount(props.label);
    setTimeout(() => {
      document
        .querySelector('[data-slot="file-drop-zone"]')
        ?.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true }));
    }, 200);
    return (
      <div class="p-8">
        <ConfirmedUpload {...props} />
      </div>
    );
  },
};

/** Confirmed: the grant never answers here, so the indeterminate progress bar stays. */
export const Uploading: StoryObj<typeof meta> = {
  render: () => {
    openOnMount(
      props.label,
      new File([new Uint8Array(48_213)], "monstera.jpg", { type: "image/jpeg" }),
    );
    setTimeout(() => {
      [...document.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent?.trim() === "Confirm")
        ?.click();
    }, 300);
    return (
      <div class="p-8">
        <ConfirmedUpload {...props} />
      </div>
    );
  },
};
