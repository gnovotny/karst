import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { ErrorState } from "./error-state";

const meta = { title: "Catalog/Composite/ErrorState" } satisfies Meta;

export default meta;

/** A server function's answer, an unreached server, and a code fault (the title alone). */
export const States: StoryObj<typeof meta> = {
  render: () => (
    <div class="grid gap-6 p-6 sm:grid-cols-3">
      <ErrorState
        error={Object.assign(new Error("A due date is required for tasks."), {
          code: "KST_UNCAUGHT_THROW",
          fault: "user",
        })}
        onRetry={() => undefined}
      />
      <ErrorState
        error={Object.assign(new Error("KST_SERVER_OPERATION_OUTCOME_UNKNOWN: no answer"), {
          code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
          fault: "system",
        })}
        onRetry={() => undefined}
      />
      <ErrorState error={new TypeError("Cannot read properties of undefined")} />
    </div>
  ),
};
