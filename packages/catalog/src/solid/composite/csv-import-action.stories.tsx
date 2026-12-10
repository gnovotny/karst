import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { CsvImportAction } from "./csv-import-action";
import type { CsvImportField } from "./csv-import";

const meta = { title: "Catalog/Composite/CsvImportAction" } satisfies Meta;

export default meta;

const FIELDS: readonly CsvImportField[] = [
  { name: "name", label: "Name", input: "text", required: true },
  { name: "stock", label: "Stock", input: "number", required: false },
  {
    name: "status",
    label: "Status",
    input: "enum",
    required: true,
    options: ["draft", "active", "archived"],
  },
];

const VALID = `Name,Stock,Status
Monstera,12,active
Fern,4,draft
Pothos,30,active
Calathea,0,archived
Snake plant,8,active
Peace lily,5,draft
`;

/** Opens the dialog, then picks plants.csv with `text` in its drop zone when one is given. */
const pickOnMount = (text?: string) => {
  setTimeout(() => {
    [...document.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === "Import plants")
      ?.click();
    if (text === undefined) return;
    setTimeout(() => {
      const input = document.querySelector<HTMLInputElement>('input[type="file"]');
      if (input === null) return;
      const transfer = new DataTransfer();
      transfer.items.add(new File([text], "plants.csv", { type: "text/csv" }));
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }, 100);
  }, 50);
};

const run = () => new Promise<{ readonly count: number }>(() => {});

/** The button at rest. */
export const Default: StoryObj<typeof meta> = {
  render: () => (
    <div class="p-8">
      <CsvImportAction label="Import plants" collection="plants" fields={FIELDS} run={run} />
    </div>
  ),
};

/** The dialog before a file is chosen: the drop zone with the row cap. */
export const Choose: StoryObj<typeof meta> = {
  render: () => {
    pickOnMount();
    return (
      <div class="p-8">
        <CsvImportAction label="Import plants" collection="plants" fields={FIELDS} run={run} />
      </div>
    );
  },
};

/** A parsed file: the chosen file and the preview of its first five rows before confirming. */
export const Preview: StoryObj<typeof meta> = {
  render: () => {
    pickOnMount(VALID);
    return (
      <div class="p-8">
        <CsvImportAction label="Import plants" collection="plants" fields={FIELDS} run={run} />
      </div>
    );
  },
};

/** A file that does not match the fields: the parse error in the dialog; Confirm stays disabled. */
export const Invalid: StoryObj<typeof meta> = {
  render: () => {
    pickOnMount("Title,Count\nMonstera,12\n");
    return (
      <div class="p-8">
        <CsvImportAction label="Import plants" collection="plants" fields={FIELDS} run={run} />
      </div>
    );
  },
};
