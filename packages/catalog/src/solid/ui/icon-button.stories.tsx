import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { IconButton, type IconButtonSize } from "./icon-button";

const VARIANTS = [
  "default",
  "destructive",
  "outline",
  "secondary",
  "ghost",
  "link",
  "unstyled",
] as const;
const SIZES: readonly IconButtonSize[] = ["icon-xs", "icon-sm", "icon", "icon-lg"];

// No `component`: its required `label` would make every story declare `args`.
const meta = { title: "Catalog/IconButton" } satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

const SearchIcon = () => (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </svg>
);

const TrashIcon = () => (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
  </svg>
);

/** Every size (24, 32, 36, 40 px) in every variant. */
export const SizesAndVariants: Story = {
  render: () => (
    <div class="flex flex-col gap-4 p-6">
      {SIZES.map((size) => (
        <div class="flex flex-wrap items-center gap-3" data-story-size={size}>
          {VARIANTS.map((variant) => (
            <IconButton label={`Search, ${variant} ${size}`} size={size} variant={variant}>
              <SearchIcon />
            </IconButton>
          ))}
        </div>
      ))}
    </div>
  ),
};

/** The tooltip names the button; a string adds a shortcut without replacing the label. */
export const WithTooltip: Story = {
  render: () => (
    <div class="flex items-center gap-3 p-16">
      <IconButton label="Search" variant="ghost">
        <SearchIcon />
      </IconButton>
      <IconButton label="Search" tooltip="Search (Ctrl+K)" variant="outline">
        <SearchIcon />
      </IconButton>
      <IconButton label="Delete" variant="destructive">
        <TrashIcon />
      </IconButton>
      <IconButton label="No tooltip" tooltip={false} variant="secondary">
        <SearchIcon />
      </IconButton>
    </div>
  ),
};

/** Disabled in each variant: dimmed, no pointer events, so no tooltip either. */
export const Disabled: Story = {
  render: () => (
    <div class="flex flex-wrap items-center gap-3 p-6">
      {VARIANTS.map((variant) => (
        <IconButton label={`Delete, ${variant}`} variant={variant} disabled>
          <TrashIcon />
        </IconButton>
      ))}
    </div>
  ),
};

/**
 * Hover: the pointer over a button opens its label tooltip after 260 ms (the play function sends
 * the pointer events); the hover fill itself needs a real pointer.
 */
export const Hover: Story = {
  render: () => (
    <div class="flex flex-wrap items-center gap-3 p-16">
      {VARIANTS.map((variant) => (
        <IconButton label={`Search, ${variant}`} variant={variant} data-story-hover={variant}>
          <SearchIcon />
        </IconButton>
      ))}
    </div>
  ),
  play: ({ canvasElement }) => {
    canvasElement
      .querySelector<HTMLButtonElement>('[data-story-hover="ghost"]')
      ?.dispatchEvent(new PointerEvent("pointerenter", { bubbles: true, pointerType: "mouse" }));
  },
};

/** Active: press and hold a button; every variant but `link` and `unstyled` scales to 96.5 %. */
export const Active: Story = {
  render: () => (
    <div class="flex flex-wrap items-center gap-3 p-16">
      {VARIANTS.map((variant) => (
        <IconButton label={`Delete, ${variant}`} variant={variant} tooltip={false}>
          <TrashIcon />
        </IconButton>
      ))}
    </div>
  ),
};

/** Loading: the spinner replaces the icon; the label still names the button. */
export const Loading: Story = {
  render: () => (
    <div class="flex flex-wrap items-center gap-3 p-6">
      {SIZES.map((size) => (
        <IconButton label="Save" size={size} variant="secondary" loading>
          <SearchIcon />
        </IconButton>
      ))}
    </div>
  ),
};

/**
 * Keyboard focus: the 1 px ring, and the tooltip opens because the ring shows. The play function
 * asks for the ring explicitly, so the story looks the same after a mouse click elsewhere.
 */
export const FocusVisible: Story = {
  render: () => (
    <div class="flex items-center gap-3 p-16">
      <IconButton label="Search" variant="ghost" data-story-focus="">
        <SearchIcon />
      </IconButton>
      <IconButton label="Delete" variant="outline">
        <TrashIcon />
      </IconButton>
    </div>
  ),
  play: ({ canvasElement }) => {
    canvasElement
      .querySelector<HTMLButtonElement>("[data-story-focus]")
      ?.focus({ focusVisible: true } as FocusOptions);
  },
};
