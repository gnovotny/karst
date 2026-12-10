import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { Markdown } from "@karst/chat/markdown";

const meta = { title: "Helm/Chat table" } satisfies Meta;

export default meta;

const REPLY = `Refunds by region this quarter:

| Region | Orders | Revenue | Refunds | Margin | Owner | Notes |
| :-- | --: | --: | --: | :-: | :-- | :-- |
| North | 1,204 | $48,210 | 12 | 31% | Ada | **Ahead** of plan |
| South | 980 | $39,004 | 31 | 24% | Grace | Refunds up, see \`refunds-q3\` |
| West | 1,511 | $61,870 | 8 | 35% | Linus | [Q3 report](https://example.com/q3) |

South needs a look.`;

/**
 * A Pi reply holding a table wider than the panel, at a panel's width: the table scrolls sideways in
 * its own focusable group, with Copy as Markdown and Copy as CSV under it.
 */
export const WideTable: StoryObj<typeof meta> = {
  render: () => (
    // Helm stories get only the classes the UI stylesheet scanned; the frame is inline.
    <div style={{ width: "380px", padding: "12px" }}>
      <Markdown text={REPLY} final />
    </div>
  ),
};
