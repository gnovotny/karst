import { createSignal } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import RefreshIcon from "@lucide/solid/icons/refresh-cw";
import RocketIcon from "@lucide/solid/icons/rocket";
import TrashIcon from "@lucide/solid/icons/trash";
import UndoIcon from "@lucide/solid/icons/undo-2";

import { Button, type ButtonProps } from "./button";

type Look = NonNullable<ButtonProps["variant"]>;
type Scale = NonNullable<ButtonProps["size"]>;

const meta = {
  title: "Catalog/Button",
  component: Button,
} satisfies Meta<typeof Button>;

export default meta;

/** Each look with the action a Karst project screen would give it. */
const LOOKS: readonly { readonly look: Look; readonly action: string }[] = [
  { look: "default", action: "Accept revision" },
  { look: "secondary", action: "Run checks" },
  { look: "outline", action: "Compare" },
  { look: "ghost", action: "Dismiss" },
  { look: "destructive", action: "Drop table" },
  { look: "link", action: "View diff" },
  { look: "unstyled", action: "Raw" },
];

const WORDED: readonly Scale[] = ["xs", "sm", "default", "lg"];
const SQUARE: readonly Scale[] = ["icon-xs", "icon-sm", "icon", "icon-lg"];

/** A grid: one row per look, one column per size, worded sizes first and square ones after. */
export const Grid: StoryObj<typeof meta> = {
  render: () => (
    <div class="grid grid-cols-[auto_repeat(8,auto)] items-center justify-start gap-3 p-6 text-xs">
      <span />
      {[...WORDED, ...SQUARE].map((scale) => (
        <span class="text-muted-foreground">{scale}</span>
      ))}
      {LOOKS.map(({ look, action }) => (
        <>
          <span class="text-muted-foreground">{look}</span>
          {WORDED.map((scale) => (
            <Button variant={look} size={scale}>
              {action}
            </Button>
          ))}
          {SQUARE.map((scale) => (
            <Button variant={look} size={scale} aria-label={`${action} (${scale})`}>
              <RocketIcon />
            </Button>
          ))}
        </>
      ))}
    </div>
  ),
};

/** The project header's revision actions at the small size, each led by its icon. */
const TOOLBAR: readonly {
  readonly look: Look;
  readonly label: string;
  readonly Icon: typeof RocketIcon;
}[] = [
  { look: "default", label: "Deliver", Icon: RocketIcon },
  { look: "secondary", label: "Rerun gate", Icon: RefreshIcon },
  { look: "ghost", label: "Revert to 41", Icon: UndoIcon },
];

/** A toolbar of revision actions; discarding the candidate is a bare square at the end. */
export const RevisionToolbar: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex items-center gap-2 border-b border-border p-4">
      {TOOLBAR.map(({ look, label, Icon }) => (
        <Button variant={look} size="sm">
          <Icon />
          {label}
        </Button>
      ))}
      <Button aria-label="Discard candidate" size="icon-sm" variant="destructive">
        <TrashIcon />
      </Button>
    </div>
  ),
};

/**
 * Busy buttons. Press "Accept revision" to watch it hold for two seconds: the spinner shows, the
 * label reads "Checking", further presses do nothing and focus stays put. The square ones keep a
 * screen-reader name while the spinner replaces their icon.
 */
export const Busy: StoryObj<typeof meta> = {
  render: () => {
    const [checking, setChecking] = createSignal(false);
    const accept = (): void => {
      setChecking(true);
      setTimeout(() => setChecking(false), 2_000);
    };
    return (
      <div class="flex flex-col items-start gap-4 p-6">
        <Button loading={checking()} loadingLabel="Checking" onClick={accept}>
          Accept revision
        </Button>
        <div class="flex flex-wrap items-center gap-3">
          {LOOKS.filter(({ look }) => look !== "unstyled").map(({ look, action }) => (
            <Button variant={look} loading>
              {action}
            </Button>
          ))}
        </div>
        <div class="flex items-center gap-3">
          <Button variant="outline" size="xs" loading loadingLabel="Syncing">
            Sync rows
          </Button>
          <Button variant="secondary" size="icon" loading aria-label="Rerun gate">
            <RefreshIcon />
          </Button>
          <Button variant="ghost" size="icon-lg" loading>
            <UndoIcon />
            <span class="sr-only">Revert to 41</span>
          </Button>
        </div>
      </div>
    );
  },
};

/** Disabled in every look: dimmed to 42 % and deaf to the pointer. */
export const Unavailable: StoryObj<typeof meta> = {
  render: () => (
    <fieldset class="flex flex-wrap items-center gap-3 p-6">
      <legend class="mb-2 text-sm text-muted-foreground">No candidate revision to act on</legend>
      {LOOKS.map(({ look, action }) => (
        <Button variant={look} disabled>
          {action}
        </Button>
      ))}
    </fieldset>
  ),
};

/** The `link` look inside a gate message, where it takes the line's height and no padding. */
export const InProse: StoryObj<typeof meta> = {
  render: () => (
    <p class="max-w-prose p-6 text-sm leading-6">
      The gate refused revision 42: two type errors in <code>src/routes/orders.tsx</code>.{" "}
      <Button variant="link" size="sm">
        Open the diagnostics
      </Button>
      , or{" "}
      <Button variant="link" size="lg">
        return to revision 41
      </Button>
      .
    </p>
  ),
};

/** Triggers whose menu is open (`aria-expanded`), then a field-bound action marked invalid. */
const MARKED: readonly { readonly look: Look; readonly label: string; readonly invalid?: true }[] =
  [
    { look: "ghost", label: "Branch: main" },
    { look: "outline", label: "Environment: dev" },
    { look: "outline", label: "Choose a table", invalid: true },
  ];

export const OpenOrInvalid: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex items-center gap-3 p-6">
      {MARKED.map(({ look, label, invalid }) =>
        invalid ? (
          <Button variant={look} aria-invalid="true">
            {label}
          </Button>
        ) : (
          <Button variant={look} aria-expanded="true">
            {label}
          </Button>
        ),
      )}
    </div>
  ),
};

/** The keyboard focus ring: 1 px of `--ring`, flush with the edge. The story focuses "Compare". */
export const KeyboardFocus: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex items-center gap-3 p-6">
      {LOOKS.filter(({ look }) => look !== "unstyled").map(({ look, action }) => (
        <Button variant={look} data-focus-target={look === "outline" ? "" : undefined}>
          {action}
        </Button>
      ))}
    </div>
  ),
  play: ({ canvasElement }) => {
    canvasElement.querySelector<HTMLButtonElement>("[data-focus-target]")?.focus();
  },
};
