import type {
  BrowserHistoryRequestV1,
  BrowserHistoryStatusV1,
  BrowserRestoreConfirmationV1,
} from "@karst/authoring-surface/project-history-browser";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { HelmToaster } from "./helm-toaster";
import type { HistoryChannel, HistoryCommandResult } from "./history-channel";
import { HistorySteps } from "./history-steps";

const meta = { title: "Helm/History steps" } satisfies Meta;

export default meta;

type Selector = NonNullable<BrowserHistoryStatusV1["latest"]>;

const selectorOf = (seq: number): Selector => ({
  acceptedRevisionId: `apr2_b3:${seq.toString(16).padEnd(32, "a")}`,
  acceptedRecordId: `aprr3_b3:${seq.toString(16).padStart(32, "b")}`,
});

const status = (mode: "latest" | "historical"): BrowserHistoryStatusV1 => ({
  incarnation: "inc-1",
  selection:
    mode === "latest"
      ? { mode: "latest", generation: 1 }
      : { mode: "historical", generation: 2, target: selectorOf(1), origin: { kind: "revision" } },
  activation: { kind: "active" },
  latest: selectorOf(3),
  latestSequence: 3,
  shortLength: 7,
  active: { selector: selectorOf(3), sequence: 3, versionId: "ver-3" },
  served: null,
  agentEditing: false,
  untouchedStarter: null,
  starterContent: false,
});

/** Three revisions, newest first; `restore` answers Undo and Redo. */
function channelOf(
  restore: (
    request: Extract<BrowserHistoryRequestV1, { kind: "restore_revision" }>,
  ) => Promise<HistoryCommandResult>,
  mode: "latest" | "historical" = "latest",
): HistoryChannel {
  return {
    send(request) {
      if (request.kind === "restore_revision") return restore(request);
      if (request.kind !== "read_history")
        return Promise.resolve({ kind: "unknown", message: "This story saves nothing." });
      if (request.query.kind === "status")
        return Promise.resolve({ kind: "served", value: { kind: "status", status: status(mode) } });
      if (request.query.kind === "revisions")
        return Promise.resolve({
          kind: "served",
          value: {
            kind: "revisions",
            page: {
              observationVersion: 1,
              order: "newest-first",
              entries: [3, 2, 1].map((seq) => ({
                sequence: seq,
                annotation: {
                  revision: 1,
                  accepted: selectorOf(seq),
                  sequence: seq,
                  acceptedAt: Date.now() - (4 - seq) * 60_000,
                  origin: seq === 1 ? "opening" : "agent",
                  title: `Revision ${seq}`,
                  description: null,
                  milestoneId: null,
                  titleSource: "supplied",
                  titleFormatVersion: null,
                  version: 1,
                  restoreProvenance: null,
                },
              })),
              nextCursor: null,
            },
          },
        });
      return Promise.resolve({ kind: "unknown", message: "This story reads nothing else." });
    },
    subscribe: () => () => {},
    close: () => {},
  };
}

const MISFITS: BrowserRestoreConfirmationV1 = {
  assessmentId: "aa2_b3:story",
  reasons: ["Restoring changes the Todo table's shape while the application holds rows."],
  misfits: [
    {
      id: "enum/Todo/status/archived",
      kind: "enum",
      entity: "Todo",
      field: "status",
      value: "archived",
      rows: 3,
      options: [
        { action: "map-value", to: "open", rows: 3 },
        { action: "map-value", to: "done", rows: 3 },
        { action: "delete-rows", rows: 3 },
      ],
    },
  ],
};

const RENAMES: BrowserRestoreConfirmationV1 = {
  assessmentId: "aa2_b3:story",
  reasons: [],
  renameQuestions: [
    {
      id: "rename/field/Todo/title",
      kind: "field",
      entity: "Todo",
      from: "title",
      options: [{ action: "rename", to: "name" }, { action: "unrelated" }],
    },
  ],
};

const asking =
  (confirmation: BrowserRestoreConfirmationV1) =>
  (request: Extract<BrowserHistoryRequestV1, { kind: "restore_revision" }>) =>
    Promise.resolve<HistoryCommandResult>(
      request.confirmation === undefined
        ? {
            kind: "served",
            value: {
              kind: "restore",
              outcome: "confirmation-required",
              target: selectorOf(2),
              confirmation,
            },
          }
        : { kind: "unknown", message: "This story saves nothing." },
    );

/** Helm's header strip: the steps, and Helm's toast region. */
function Strip(props: { readonly channel: HistoryChannel }) {
  return (
    <div class="flex h-12 items-center gap-2 border-b bg-sidebar px-3 text-sidebar-foreground font-sans">
      <HistorySteps channel={props.channel} />
      <HelmToaster />
    </div>
  );
}

const press = async (action: string): Promise<void> => {
  const deadline = Date.now() + 3000;
  let button: HTMLButtonElement | null = null;
  while (
    (button = document.querySelector(`[data-helm-action="${action}"]`)) === null ||
    button.disabled
  ) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${action}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  button.click();
};

/** Latest is selected: Undo restores revision 2; there is nothing to redo. */
export const Enabled: StoryObj<typeof meta> = {
  render: () => <Strip channel={channelOf(asking(MISFITS))} />,
};

/** A historical view is selected: restores apply to latest only, so neither step is offered. */
export const Disabled: StoryObj<typeof meta> = {
  render: () => <Strip channel={channelOf(asking(MISFITS), "historical")} />,
};

/** Undo is running: it shows loading and Redo waits. */
export const Running: StoryObj<typeof meta> = {
  render: () => <Strip channel={channelOf(() => new Promise(() => {}))} />,
  play: () => press("undo"),
};

/** The server asks before Undo goes on: its reason and a misfit to answer, then the hold. */
export const ConfirmDialog: StoryObj<typeof meta> = {
  render: () => <Strip channel={channelOf(asking(MISFITS))} />,
  play: () => press("undo"),
};

/** A rename question, asked before any misfit. */
export const ConfirmRename: StoryObj<typeof meta> = {
  render: () => <Strip channel={channelOf(asking(RENAMES))} />,
  play: () => press("undo"),
};

/** A refused Undo reports as an error toast. */
export const ErrorToast: StoryObj<typeof meta> = {
  render: () => (
    <Strip
      channel={channelOf(() =>
        Promise.resolve({
          kind: "refused",
          diagnostics: [
            {
              code: "KST_HISTORY_STATE_CONFLICT",
              fault: "user",
              message: "A revision was saved since this step was planned.",
              repair: { id: "resolve-history-state", params: { reason: "latest-moved" } },
            },
          ],
        }),
      )}
    />
  ),
  play: () => press("undo"),
};
