import { createSignal, untrack } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Comments, type CommentItem } from "./comments";

const meta = { title: "Catalog/Composite/Comments" } satisfies Meta;

export default meta;

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

const DISCUSSION: readonly CommentItem[] = [
  {
    id: "1",
    body: "Can we ship the refund flow this week?",
    author: "Sam Rivera",
    createdAt: minutesAgo(180),
  },
  {
    id: "2",
    body: "Yes, once QA signs off.\nI'll post the build here.",
    author: "Priya Natarajan",
    createdAt: minutesAgo(12),
  },
  { id: "3", body: "Imported from the old tracker.", author: null, createdAt: null },
];

const Thread = (props: {
  readonly initial: readonly CommentItem[];
  readonly outcome?: "fail" | "hang";
}) => {
  const [comments, setComments] = createSignal(untrack(() => props.initial));
  return (
    <div class="max-w-md p-6">
      <Comments
        comments={comments()}
        placeholder="Write a comment"
        onAdd={async (body) => {
          if (props.outcome === "hang") return new Promise<void>(() => {});
          await new Promise((resolve) => setTimeout(resolve, 600));
          if (props.outcome === "fail") throw new Error("The server refused the comment.");
          setComments((list) => [
            ...list,
            { id: String(list.length + 1), body, author: "You", createdAt: new Date() },
          ]);
        }}
      />
    </div>
  );
};

// Types into the composer and sends with Ctrl+Enter, as a person would.
const post = async (canvas: HTMLElement, body: string) => {
  const box = canvas.querySelector("textarea")!;
  box.focus();
  box.value = body;
  box.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  box.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true }),
  );
};

/** Authors with avatars and relative times, a multi-line body, and a comment without either. */
export const Discussion: StoryObj<typeof meta> = {
  render: () => <Thread initial={DISCUSSION} />,
};

/** No comments yet: the empty state above the composer. */
export const Empty: StoryObj<typeof meta> = {
  render: () => <Thread initial={[]} />,
};

/** A post in flight: Send shows its spinner and the draft stays. */
export const Posting: StoryObj<typeof meta> = {
  render: () => <Thread initial={DISCUSSION.slice(0, 2)} outcome="hang" />,
  play: async ({ canvasElement }) => post(canvasElement, "Build 412 is on staging."),
};

/** The post failed: the draft stays and the reason shows under the composer. */
export const Failed: StoryObj<typeof meta> = {
  render: () => <Thread initial={DISCUSSION.slice(0, 2)} outcome="fail" />,
  play: async ({ canvasElement }) => post(canvasElement, "Build 412 is on staging."),
};
