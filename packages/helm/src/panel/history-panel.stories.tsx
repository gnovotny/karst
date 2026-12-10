import type {
  BrowserHistoryRequestV1,
  BrowserHistoryStatusV1,
  BrowserHistoryValueV1,
} from "@karst/authoring-surface/project-history-browser";
import { onCleanup } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import type { HistoryChannel, HistoryCommandResult } from "./history-channel";
import { writeHistoryPanelMemory, type HistoryPanelMemory } from "./history-memory";
import { mountHistoryPanel } from "./history-panel";

const meta = { title: "Helm/History" } satisfies Meta;

export default meta;

type Selector = NonNullable<BrowserHistoryStatusV1["latest"]>;
type RevisionPage = Extract<BrowserHistoryValueV1, { kind: "revisions" }>["page"];
type Revision = RevisionPage["entries"][number]["annotation"];
type MilestonePage = Extract<BrowserHistoryValueV1, { kind: "milestones" }>["page"];
type Milestone = MilestonePage["entries"][number];

/** The accepted selector of occurrence `seq`, in the wire's id grammar. */
const selectorOf = (seq: number): Selector => ({
  acceptedRevisionId: `apr2_b3:${seq.toString(16).padEnd(32, "a")}`,
  acceptedRecordId: `aprr3_b3:${seq.toString(16).padStart(32, "b")}`,
});

const annotation = (
  seq: number,
  title: string,
  rest: Partial<Pick<Revision, "description" | "milestoneId" | "restoreProvenance">> & {
    readonly generated?: boolean;
  } = {},
): Revision => ({
  revision: 1,
  accepted: selectorOf(seq),
  sequence: seq,
  // Six revisions an hour apart, the newest an hour ago.
  acceptedAt: Date.now() - (7 - seq) * 3_600_000,
  origin: seq === 1 ? "opening" : seq === 4 ? "studio" : "agent",
  title,
  description: rest.description ?? null,
  milestoneId: rest.milestoneId ?? null,
  titleSource: rest.generated ? "generated" : "supplied",
  titleFormatVersion: rest.generated ? 1 : null,
  version: 1,
  restoreProvenance: rest.restoreProvenance ?? null,
});

// Six revisions, newest first: the onboarding milestone is completed, billing is open and default.
const REVISIONS: readonly Revision[] = [
  annotation(6, "Invoice totals include tax", {
    description: "The invoice footer sums line items and applies the customer's tax rate.",
    milestoneId: "billing-page",
  }),
  annotation(5, "Add the invoice list", { milestoneId: "billing-page" }),
  annotation(4, "Restore the welcome copy", {
    milestoneId: "onboarding",
    restoreProvenance: {
      kind: "revision",
      target: selectorOf(2),
      targetSequence: 2,
      targetTitle: "Welcome screen",
    },
  }),
  annotation(3, "Sign-up form validates email", { milestoneId: "onboarding" }),
  annotation(2, "Welcome screen", {
    description: "A first screen with the product name and a Get started button.",
    milestoneId: "onboarding",
  }),
  annotation(1, "Create project", { generated: true }),
];

const MILESTONES: readonly Milestone[] = [
  {
    revision: 1,
    id: "billing-page",
    title: "Billing page",
    description: "Invoices a customer can list, open and pay.",
    status: "open",
    returnTarget: null,
    returnTargetSequence: null,
    version: 2,
    memberCount: 2,
  },
  {
    revision: 1,
    id: "onboarding",
    title: "Onboarding",
    description: null,
    status: "completed",
    returnTarget: selectorOf(4),
    returnTargetSequence: 4,
    version: 3,
    memberCount: 3,
  },
];

const POPULATED_STATUS: BrowserHistoryStatusV1 = {
  incarnation: "inc-1",
  selection: { mode: "latest", generation: 6 },
  activation: { kind: "active" },
  latest: selectorOf(6),
  latestSequence: 6,
  shortLength: 7,
  active: { selector: selectorOf(6), sequence: 6, versionId: "ver-6" },
  served: {
    selector: selectorOf(6),
    sequence: 6,
    versionId: "ver-6",
    clientImageId: "img-6",
    promotionCursor: { epoch: "epoch-1", seq: 6 },
    availability: "active",
  },
  agentEditing: false,
  untouchedStarter: null,
  starterContent: false,
};

const EMPTY_STATUS: BrowserHistoryStatusV1 = {
  incarnation: "inc-1",
  selection: { mode: "latest", generation: 0 },
  activation: null,
  latest: null,
  latestSequence: null,
  shortLength: 7,
  active: null,
  served: null,
  agentEditing: false,
  untouchedStarter: null,
  starterContent: false,
};

const key = (selector: Selector): string =>
  `${selector.acceptedRevisionId}/${selector.acceptedRecordId}`;

/** Answers every `read_history` query from `revisions` and `milestones`; a change is refused. */
function fixtureChannel(
  status: BrowserHistoryStatusV1,
  revisions: readonly Revision[],
  milestones: readonly Milestone[],
  options: {
    /** The first revision page names a next page, which never arrives. */
    readonly more?: boolean;
    /** A change never settles. */
    readonly hang?: boolean;
  } = {},
): HistoryChannel {
  const served = (value: BrowserHistoryValueV1): Promise<HistoryCommandResult> =>
    Promise.resolve({ kind: "served", value });
  const missing = (reason: string, message: string): Promise<HistoryCommandResult> =>
    Promise.resolve({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_HISTORY_STATE_CONFLICT",
          fault: "user",
          message,
          repair: { id: "resolve-history-state", params: { reason } },
        },
      ],
    });
  return {
    send(request: BrowserHistoryRequestV1) {
      if (request.kind !== "read_history")
        return options.hang
          ? new Promise(() => {})
          : Promise.resolve({ kind: "unknown", message: "This story saves nothing." });
      const query = request.query;
      switch (query.kind) {
        case "status":
          return served({ kind: "status", status });
        case "revisions":
          if (query.cursor !== undefined) return new Promise(() => {});
          return served({
            kind: "revisions",
            page: {
              observationVersion: 1,
              order: "newest-first",
              entries: revisions.map((item, index) => ({
                sequence: revisions.length - index,
                annotation: item,
              })),
              nextCursor: options.more ? { observationVersion: 1, beforeSequence: 1 } : null,
            },
          });
        case "milestones":
          return served({
            kind: "milestones",
            page: {
              observationVersion: 1,
              entries: milestones,
              nextCursor: null,
              defaultMilestoneId: milestones.find((item) => item.status === "open")?.id ?? null,
            },
          });
        case "milestone-members":
          return served({
            kind: "milestone-members",
            page: {
              observationVersion: 1,
              milestoneId: query.milestoneId,
              entries: [...revisions]
                .reverse()
                .filter((item) => item.milestoneId === query.milestoneId)
                .map((item, index) => ({ sequence: index + 1, selector: item.accepted })),
              nextCursor: null,
            },
          });
        case "revision": {
          const found = revisions.find((item) => key(item.accepted) === key(query.selector));
          return found
            ? served({ kind: "revision", revision: found })
            : missing("missing-revision", "No accepted revision has that selector.");
        }
        case "milestone": {
          const found = milestones.find((item) => item.id === query.milestoneId);
          return found
            ? served({ kind: "milestone", milestone: found })
            : missing("missing-milestone", "No milestone has that ID.");
        }
      }
    },
    subscribe: () => () => {},
    close: () => {},
  };
}

/** Every read refused: the project service cannot open the history store. */
const refusedChannel: HistoryChannel = {
  send: () =>
    Promise.resolve({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SHAPE_ASSESSMENT_DATABASE_UNAVAILABLE",
          fault: "system",
          message:
            "The project history store is unavailable: the project service is still opening it. Retry once it settles.",
          repair: { id: "retry-after", params: { reason: "database-unavailable" } },
        },
      ],
    }),
  subscribe: () => () => {},
  close: () => {},
};

/** The tab's saved memory: the section shown, no edits and nothing pending. */
const memoryOf = (section: HistoryPanelMemory["section"]): HistoryPanelMemory => ({
  section,
  edits: {},
  pending: null,
  invalidPending: null,
});

/** Mounts the tab as the shell does, with the story's Helm shell marked open on the History tab. */
function Tab(props: {
  readonly channel: HistoryChannel;
  readonly section?: HistoryPanelMemory["section"];
  readonly memory?: Partial<HistoryPanelMemory>;
}) {
  let mount: ReturnType<typeof mountHistoryPanel> | undefined;
  onCleanup(() => mount?.dispose());
  return (
    <div
      class="flex min-h-0 flex-1 flex-col bg-sidebar text-sidebar-foreground font-sans"
      style={{ width: "520px", height: "100vh" }}
      ref={(element: HTMLDivElement) => {
        queueMicrotask(() => {
          const shell = element.closest<HTMLElement>("[data-helm-shell]");
          if (shell) {
            shell.dataset.state = "open";
            shell.dataset.tab = "history";
          }
          // The tab keeps its section and edits in session storage; each story starts from its own.
          writeHistoryPanelMemory({ ...memoryOf(props.section ?? "revisions"), ...props.memory });
          mount = mountHistoryPanel(element, { channel: props.channel });
        });
      }}
    />
  );
}

/** Six revisions in two milestones; the newest is the active application. */
export const Populated: StoryObj<typeof meta> = {
  render: () => <Tab channel={fixtureChannel(POPULATED_STATUS, REVISIONS, MILESTONES)} />,
};

/** The same history on the Milestones section. */
export const Milestones: StoryObj<typeof meta> = {
  render: () => (
    <Tab channel={fixtureChannel(POPULATED_STATUS, REVISIONS, MILESTONES)} section="milestones" />
  ),
};

/** A project with no accepted revision yet. */
export const Empty: StoryObj<typeof meta> = {
  render: () => <Tab channel={fixtureChannel(EMPTY_STATUS, [], [])} />,
};

/** Every read refused: the diagnostic shows with Retry. */
export const Refused: StoryObj<typeof meta> = {
  render: () => <Tab channel={refusedChannel} />,
};

const HISTORICAL_STATUS: BrowserHistoryStatusV1 = {
  ...POPULATED_STATUS,
  selection: {
    mode: "historical",
    generation: 7,
    target: selectorOf(4),
    origin: { kind: "milestone", milestoneId: "onboarding", milestoneTitle: "Onboarding" },
  },
  active: { selector: selectorOf(4), sequence: 4, versionId: "ver-4" },
};

/** Waits for the `nth` control named `action` to be enabled, then clicks it. */
const press = async (action: string, nth = 0): Promise<void> => {
  const deadline = Date.now() + 3000;
  for (;;) {
    const button = document.querySelectorAll<HTMLButtonElement>(
      `[data-history-action="${action}"]`,
    )[nth];
    if (button !== undefined && !button.disabled) {
      button.click();
      return;
    }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${action}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

/** Kobalte's menu opens on pointer down. */
const openMenu = async (): Promise<void> => {
  await press("milestone-menu");
  document
    .querySelector<HTMLElement>('[data-history-action="milestone-menu"]')
    ?.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" }),
    );
};

/** The first reads have not answered. */
export const Loading: StoryObj<typeof meta> = {
  render: () => (
    <Tab
      channel={{ send: () => new Promise(() => {}), subscribe: () => () => {}, close: () => {} }}
    />
  ),
};

/** A milestone's return point is the view: the version bar offers Return to latest and Restore this view. */
export const HistoricalView: StoryObj<typeof meta> = {
  render: () => <Tab channel={fixtureChannel(HISTORICAL_STATUS, REVISIONS, MILESTONES)} />,
};

/** A revision's row open on its detail: ids, the annotation form and its actions. */
export const RevisionOpen: StoryObj<typeof meta> = {
  render: () => <Tab channel={fixtureChannel(POPULATED_STATUS, REVISIONS, MILESTONES)} />,
  play: () => press("revision-detail", 1),
};

/** A completed milestone open, its "…" menu showing Reopen, the defaults and Delete group. */
export const MilestoneOpen: StoryObj<typeof meta> = {
  render: () => (
    <Tab channel={fixtureChannel(POPULATED_STATUS, REVISIONS, MILESTONES)} section="milestones" />
  ),
  play: async () => {
    await press("milestone-detail", 1);
    await openMenu();
  },
};

/** Delete group asks first: a destructive confirmation that says the revisions stay. */
export const DeleteMilestoneConfirm: StoryObj<typeof meta> = {
  render: () => (
    <Tab channel={fixtureChannel(POPULATED_STATUS, REVISIONS, MILESTONES)} section="milestones" />
  ),
  play: async () => {
    await press("milestone-detail");
    await openMenu();
    // A menu item chooses on pointer up.
    await press("delete-milestone");
    document
      .querySelector<HTMLElement>('[data-history-action="delete-milestone"]')
      ?.dispatchEvent(
        new PointerEvent("pointerup", { bubbles: true, button: 0, pointerType: "mouse" }),
      );
  },
};

/** A change whose outcome is unknown survives a reload: Retry sends it again with its original ID. */
export const PendingUnknown: StoryObj<typeof meta> = {
  render: () => (
    <Tab
      channel={fixtureChannel(POPULATED_STATUS, REVISIONS, MILESTONES)}
      memory={{
        pending: {
          kind: "update_history",
          operationId: "history-story-pending",
          operation: { kind: "set-default-milestone", milestoneId: "billing-page" },
        },
      }}
    />
  ),
};

/** The saved request no longer parses: its text stays to copy until discarded. */
export const InvalidPending: StoryObj<typeof meta> = {
  render: () => (
    <Tab
      channel={fixtureChannel(POPULATED_STATUS, REVISIONS, MILESTONES)}
      memory={{ invalidPending: '{"kind":"update_history","operationId":' }}
    />
  ),
};

/** Save annotation is running: it shows loading and the other actions wait. */
export const Busy: StoryObj<typeof meta> = {
  render: () => (
    <Tab channel={fixtureChannel(POPULATED_STATUS, REVISIONS, MILESTONES, { hang: true })} />
  ),
  play: async () => {
    await press("revision-detail", 1);
    await press("save-revision");
  },
};

/** Load more is reading the next page. */
export const LoadingMore: StoryObj<typeof meta> = {
  render: () => (
    <Tab channel={fixtureChannel(POPULATED_STATUS, REVISIONS, MILESTONES, { more: true })} />
  ),
  play: () => press("more-revisions"),
};
