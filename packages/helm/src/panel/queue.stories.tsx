import { createSignal } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import type { HelmCommandResult } from "@karst/chat/binding";
import { ChatQueueView } from "@karst/chat/chat";
import type { HelmQueue } from "@karst/chat/state";

const meta = { title: "Helm/Queue" } satisfies Meta;

export default meta;

const QUEUE: HelmQueue = {
  steering: ["Use bars, not lines, for the monthly totals"],
  followUp: [
    "Then add a table under the chart with one row per month and the change from the month before it",
    "Export the chart as PNG",
  ],
  host: ["Summarise the open tasks"],
};

/** The queue as Helm shows it, between the composer and the conversation controls. */
function Frame(props: { readonly queue: HelmQueue; readonly clear: HelmCommandResult }) {
  const [queue, setQueue] = createSignal(props.queue);
  return (
    <div
      class="bg-sidebar text-sidebar-foreground font-sans"
      style={{ width: "520px", "min-height": "100vh" }}
    >
      <ChatQueueView
        queue={queue}
        command={() =>
          new Promise((resolve) =>
            setTimeout(() => {
              if (props.clear.ok) setQueue({ ...queue(), steering: [], followUp: [] });
              resolve(props.clear);
            }, 600),
          )
        }
        hostLabel="Application"
        class="space-y-2 border-b border-sidebar-border px-3 py-2 text-xs"
        marks={undefined}
      />
    </div>
  );
}

const CLEARED: HelmCommandResult = {
  ok: true,
  response: { id: "r1", ok: true, command: "clear_queue" },
};

/** Pi's steering and follow-up messages and an application send, in that order. */
export const Queued: StoryObj<typeof meta> = {
  render: () => <Frame queue={QUEUE} clear={CLEARED} />,
};

/** Clear queue refused: the reason shows above the queue, which stays. */
export const ClearRefused: StoryObj<typeof meta> = {
  render: () => (
    <Frame
      queue={QUEUE}
      clear={{
        ok: false,
        failure: {
          kind: "pi",
          requestId: null,
          command: "clear_queue",
          error: "The queue changed while it was being cleared.",
        },
      }}
    />
  ),
};

/** Ten queued messages: the list stops at seven rows and scrolls. */
export const Long: StoryObj<typeof meta> = {
  render: () => (
    <Frame
      queue={{
        steering: [],
        followUp: Array.from({ length: 10 }, (_, at) => `Follow-up message ${String(at + 1)}`),
        host: [],
      }}
      clear={CLEARED}
    />
  ),
};
