import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { CodeBlock } from "./code-block";

const meta = { title: "Catalog/CodeBlock" } satisfies Meta;

export default meta;

const SOURCE = `export async function churnBatch() {
  const flavor = await getFlavor("pistachio");
  const base = await dairy.fetch({ flavor });
  await freezer.store(base, { temp: "-14C" });
  return base.gallons;
}`;

/** A titled file with line numbers, and a bare block with its floating copy button. */
export const Default: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex max-w-xl flex-col gap-6 p-6">
      <CodeBlock code={SOURCE} language="ts" title="churn.ts" lineNumbers />
      <CodeBlock code={`pnpm add karst\npnpm karst dev`} language="bash" />
    </div>
  ),
};

/** A patch, a removed side with a label, and a compact block cut at `maxChars`. */
export const Diff: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex max-w-xl flex-col gap-6 p-6">
      <CodeBlock
        diff
        language="ts"
        title="src/pricing.ts"
        code={`@@ -1,4 +1,4 @@\n export function price(item: Item) {\n-  return item.cents / 100;\n+  return Math.round(item.cents) / 100;\n }`}
      />
      <CodeBlock
        mark="remove"
        label="Before"
        title="config.json"
        language="json"
        code={`{\n  "retries": 3\n}`}
      />
      <CodeBlock compact maxChars={120} language="ts" code={SOURCE} />
    </div>
  ),
};

const LONG = Array.from(
  { length: 60 },
  (_, index) => `export const scoop${String(index + 1)} = churn(${String(index + 1)});`,
).join("\n");

/** A file opened at line 42: the line is tinted and scrolled into view. */
export const MarkLine: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex max-w-xl flex-col gap-6 p-6">
      <CodeBlock code={LONG} language="ts" title="src/scoops.ts" lineNumbers markLine={42} />
    </div>
  ),
};

/** A block that fills a 320 px pane and scrolls inside it. */
export const Fill: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex h-80 max-w-xl flex-col p-6">
      <CodeBlock code={LONG} language="ts" title="src/scoops.ts" lineNumbers fill />
    </div>
  ),
};
