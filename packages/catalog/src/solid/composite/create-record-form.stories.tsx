import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { CreateRecordForm, type CreateRecordField } from "./create-record-form";

const meta = { title: "Catalog/Composite/CreateRecordForm" } satisfies Meta;

export default meta;

const FIELDS: readonly CreateRecordField[] = [
  { name: "name", label: "Name", input: "text", required: true },
  { name: "notes", label: "Notes", input: "text", required: false },
  { name: "stock", label: "Stock", input: "number", required: false },
  {
    name: "status",
    label: "Status",
    input: "enum",
    required: true,
    options: ["draft", "active", "archived"],
  },
  { name: "featured", label: "Featured", input: "boolean", required: false },
  {
    name: "supplier",
    label: "Supplier",
    input: "relationship",
    required: false,
    loadOptions: async () => [
      { value: "s1", label: "Greenhouse Co." },
      { value: "s2", label: "Fern & Moss" },
    ],
  },
  { name: "kind", label: "Kind", fixed: "plant" },
];

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Clicks the button named `name` once the story has rendered. */
const clickOnMount = (name: string) => {
  setTimeout(() => {
    [...document.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === name)
      ?.click();
  }, 50);
};

const Frame = (props: { readonly children: unknown }) => (
  <div class="w-full max-w-[420px] p-8">{props.children as never}</div>
);

/** The create form: required fields, every input kind, a multi-line text field. */
export const Create: StoryObj<typeof meta> = {
  render: () => (
    <Frame>
      <CreateRecordForm
        label="Add plant"
        fields={FIELDS}
        multiline={["notes"]}
        run={() => wait(1_200)}
      />
    </Frame>
  ),
};

/** Multiple enums: checkboxes for four options, a combobox of chips for nine. */
export const MultipleEnum: StoryObj<typeof meta> = {
  render: () => (
    <Frame>
      <CreateRecordForm
        label="Add expense"
        fields={[
          {
            name: "sharedBy",
            label: "Shared by",
            input: "enum",
            multiple: true,
            required: true,
            options: ["Ana", "Ben", "Chloe", "Dev"],
            colors: [
              { value: "Ana", color: "blue" },
              { value: "Ben", color: "green" },
              { value: "Chloe", color: "amber" },
              { value: "Dev", color: "purple" },
            ],
          },
          {
            name: "tags",
            label: "Tags",
            input: "enum",
            multiple: true,
            required: false,
            options: [
              "Food",
              "Rent",
              "Utilities",
              "Internet",
              "Cleaning",
              "Transport",
              "Furniture",
              "Repairs",
              "Other",
            ],
          },
        ]}
        run={() => wait(1_200)}
      />
    </Frame>
  ),
};

/** Submitted empty: the required fields are named in the alert. */
export const Missing: StoryObj<typeof meta> = {
  render: () => {
    clickOnMount("Add plant");
    return (
      <Frame>
        <CreateRecordForm label="Add plant" fields={FIELDS.slice(0, 4)} run={() => wait(0)} />
      </Frame>
    );
  },
};

/** A failed save keeps the entered values and shows the error. */
export const Failure: StoryObj<typeof meta> = {
  render: () => (
    <Frame>
      <CreateRecordForm
        label="Add plant"
        fields={[{ name: "name", label: "Name", input: "text", required: false }]}
        run={async () => {
          await wait(400);
          throw new Error("A plant with this name already exists.");
        }}
      />
    </Frame>
  ),
};

/** A related collection whose options failed to load. */
export const OptionsFailed: StoryObj<typeof meta> = {
  render: () => (
    <Frame>
      <CreateRecordForm
        label="Add plant"
        fields={[
          { name: "name", label: "Name", input: "text", required: true },
          {
            name: "supplier",
            label: "Supplier",
            input: "relationship",
            required: false,
            loadOptions: async () => {
              throw new Error("Suppliers could not be loaded.");
            },
          },
          {
            name: "grower",
            label: "Grower",
            input: "relationship",
            required: false,
            loadOptions: () => new Promise(() => {}),
          },
        ]}
        run={() => wait(0)}
      />
    </Frame>
  ),
};

/** Two steps: Next validates the first, Back returns without validating. */
export const Steps: StoryObj<typeof meta> = {
  render: () => {
    clickOnMount("Next");
    return (
      <Frame>
        <CreateRecordForm
          label="Add plant"
          fields={FIELDS.slice(0, 5)}
          steps={[
            { label: "Basics", fields: ["name", "notes"] },
            { label: "Stock", fields: ["stock", "status", "featured"] },
          ]}
          run={() => wait(1_200)}
        />
      </Frame>
    );
  },
};

/** The edit form: a button opens a dialog that loads the record. */
export const Edit: StoryObj<typeof meta> = {
  render: () => {
    clickOnMount("Edit plant");
    return (
      <Frame>
        <CreateRecordForm
          label="Edit plant"
          fields={FIELDS.slice(0, 5)}
          loadInitialValues={async () => {
            await wait(300);
            return {
              name: "Monstera",
              notes: "Bright, indirect light.",
              stock: 12,
              status: "active",
            };
          }}
          run={() => wait(1_200)}
        />
      </Frame>
    );
  },
};

/** The edit dialog while the record loads: its fields as skeletons, Save disabled. */
export const EditLoading: StoryObj<typeof meta> = {
  render: () => {
    clickOnMount("Edit plant");
    return (
      <Frame>
        <CreateRecordForm
          label="Edit plant"
          fields={FIELDS.slice(0, 5)}
          loadInitialValues={() => new Promise<{ name: string }>(() => {})}
          run={() => wait(1_200)}
        />
      </Frame>
    );
  },
};

const RECEIPT: readonly CreateRecordField[] = [
  { name: "title", label: "Title", input: "text", required: true },
  { name: "receipt", label: "Receipt", input: "file", required: true },
];

/**
 * Picks `file` on the form's file input once the story has rendered, then, with the title typed,
 * clicks `then`.
 */
const chooseOnMount = (file: File, then?: string) => {
  setTimeout(() => {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    if (input === null) return;
    const title = document.querySelector<HTMLInputElement>('input[type="text"]');
    if (then !== undefined && title !== null) {
      title.value = "Team lunch";
      title.dispatchEvent(new InputEvent("input", { bubbles: true }));
    }
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    if (then !== undefined) clickOnMount(then);
  }, 50);
};

const receiptForm = (grantUpload: () => Promise<string>) => (
  <Frame>
    <CreateRecordForm
      label="Add expense"
      fields={RECEIPT}
      fileAccept={{ receipt: "image/png,image/jpeg,application/pdf" }}
      grantUpload={grantUpload}
      maxFileBytes={1_000_000}
      run={() => wait(600)}
    />
  </Frame>
);

/** A file field: a drop zone naming the accepted types and the size cap. */
export const FileField: StoryObj<typeof meta> = {
  render: () => receiptForm(async () => "token"),
};

/** A chosen file as a chip with Remove; nothing is sent until Add expense. */
export const FileChosen: StoryObj<typeof meta> = {
  render: () => {
    chooseOnMount(new File([new Uint8Array(48_213)], "receipt.jpg", { type: "image/jpeg" }));
    return receiptForm(async () => "token");
  },
};

/** A file over the cap is refused in the input and not kept. */
export const FileTooLarge: StoryObj<typeof meta> = {
  render: () => {
    chooseOnMount(new File([new Uint8Array(1_200_000)], "scan.png", { type: "image/png" }));
    return receiptForm(async () => "token");
  },
};

/** Submitted: the grant never answers here, so the field's progress bar stays. */
export const FileUploading: StoryObj<typeof meta> = {
  render: () => {
    chooseOnMount(
      new File([new Uint8Array(48_213)], "receipt.jpg", { type: "image/jpeg" }),
      "Add expense",
    );
    return receiptForm(() => new Promise<string>(() => {}));
  },
};

/** A refused upload shows on its field, keeps the file and creates nothing. */
export const FileRefused: StoryObj<typeof meta> = {
  render: () => {
    chooseOnMount(
      new File([new Uint8Array(48_213)], "receipt.jpg", { type: "image/jpeg" }),
      "Add expense",
    );
    return receiptForm(async () => {
      throw new Error("Storage is full.");
    });
  },
};
