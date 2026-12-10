import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { createSignal, onCleanup } from "solid-js";

import { Markdown } from "./markdown";

const meta = { title: "Catalog/Markdown" } satisfies Meta;

export default meta;

const TEXT = `## Recommendation

Use **Kobalte** with *Solid UI* and \`@kobalte/core\`. See the [release notes](https://example.com/notes) or the [pricing page](/pricing).

- Accessible controls
  - Keyboard support
- Tested in three browsers

1. Install the package
2. Import the theme

> Keep the public API small.

| Model | Context | $/1M in |
| :-- | :-- | --: |
| gpt-4o | 128k | $5.00 |
| claude-3.5 | 200k | $3.00 |
| llama-3.1 | 128k | $0.90 |

\`\`\`ts
export const total = (items: Item[]) => items.reduce((sum, item) => sum + item.cents, 0);
\`\`\`

---

The paragraph after the rule.`;

/** Every block kind at the container's size: the page's 16 px and chat's \`text-sm\`. */
export const Blocks: StoryObj<typeof meta> = {
  render: () => (
    <div class="grid gap-8 p-6 lg:grid-cols-2">
      <Markdown text={TEXT} />
      <div class="rounded-xl border bg-card p-4">
        <Markdown text={TEXT} class="text-sm" />
      </div>
    </div>
  ),
};

/** Text still streaming: the unfinished bold run is repaired provisionally. */
export const Streaming: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-xl p-6">
      <Markdown text={"Steps so far:\n\n- Fetch the orders\n- Group by **cust"} final={false} />
    </div>
  ),
};

const WIDE = `| Region | Orders | Revenue | Refunds | Margin | Owner | Notes |
| :-- | --: | --: | --: | :-: | :-- | :-- |
| North | 1,204 | $48,210 | 12 | 31% | Ada | **Ahead** of plan |
| South | 980 | $39,004 | 31 | 24% | Grace | Refunds up, see \`refunds-q3\` |
| West | 1,511 | $61,870 | 8 | 35% | Linus | [Q3 report](https://example.com/q3) |`;

/**
 * A table wider than its container scrolls sideways in its own focusable region; Copy as Markdown
 * and Copy as CSV sit under it.
 */
export const WideTable: StoryObj<typeof meta> = {
  render: () => (
    <div class="grid gap-8 p-6">
      <div class="max-w-md">
        <Markdown text={WIDE} />
      </div>
      <div class="max-w-sm rounded-xl border bg-card p-4">
        <Markdown text={WIDE} class="text-sm" />
      </div>
    </div>
  ),
};

const STREAM_ROWS = WIDE.split("\n");

/**
 * A table that streams in a row at a time, for 30 s: its frame, scroll, copy actions and their
 * focus stay put while rows arrive.
 */
export const StreamingTable: StoryObj<typeof meta> = {
  render: () => {
    const [rows, setRows] = createSignal(3);
    const timer = setInterval(() => setRows((count) => count + 1), 400);
    setTimeout(() => clearInterval(timer), 30_000);
    onCleanup(() => clearInterval(timer));
    const text = () =>
      [
        ...STREAM_ROWS.slice(0, 2),
        ...Array.from({ length: rows() - 2 }, (_, at) => STREAM_ROWS[2 + (at % 3)]!),
      ].join("\n");
    return (
      <div class="max-w-md p-6">
        <Markdown text={text()} final={false} />
      </div>
    );
  },
};
