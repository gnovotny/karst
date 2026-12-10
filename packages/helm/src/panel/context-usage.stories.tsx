// Context ring stories: Helm's composer card (`ChatCardComposer`) over a stub controller whose state
// carries a context count, as Pi reports it after a turn of a Karst build session. Press the ring
// to open its popover. Every window here is 200K tokens; "pi" places the compaction point where Pi
// puts it by default, the window less its 16,384-token reserve (183,616 tokens, 91.8%).
import type { JSX } from "@solidjs/web";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import type { HelmCommandResult } from "@karst/chat/binding";
import { ChatCardComposer } from "@karst/chat/chat";
import { ChatProvider, type ChatController } from "@karst/chat/chat-controller";
import { createClassifierFormInput } from "@karst/chat/classifier-question-form";
import type { HelmCommandV1, HelmContextUsageV1 } from "@karst/chat/protocol";
import { initialHelmState, type HelmState } from "@karst/chat/state";
import { HELM_OVERLAY_MARKS } from "./helm-theme";

const meta = { title: "Helm/Context usage" } satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

const WINDOW_TOKENS = 200_000;
const PI_RESERVE_TOKENS = 16_384;

/** A chat's context as a story states it: tokens used, where it compacts, and whether it is now. */
interface Scene {
  readonly used: number;
  readonly compaction: "pi" | "off" | "unknown";
  readonly compacting?: boolean;
}

function sceneState(scene: Scene): HelmState {
  const usage: HelmContextUsageV1 = {
    tokens: scene.used,
    contextWindow: WINDOW_TOKENS,
    autoCompactAt: scene.compaction === "pi" ? WINDOW_TOKENS - PI_RESERVE_TOKENS : scene.compaction,
  };
  return {
    ...initialHelmState,
    attachment: "browser",
    contextUsage: usage,
    notices:
      scene.compacting === true
        ? [{ kind: "compaction", reason: "threshold", outcome: "started" }]
        : [],
  };
}

/** How Pi answers Compact now in a story: after `waitMs`, done, or refused for `reason`. */
interface CompactReply {
  readonly waitMs: number;
  readonly reason?: string;
}

function answerCompact(reply: CompactReply): ChatController["command"] {
  return (command: HelmCommandV1) =>
    new Promise<HelmCommandResult>((settle) => {
      setTimeout(() => {
        settle(
          reply.reason === undefined
            ? { ok: true, response: { id: "story", ok: true, command: command.type } }
            : {
                ok: false,
                failure: {
                  kind: "pi",
                  requestId: "story",
                  command: command.type,
                  error: reply.reason,
                },
              },
        );
      }, reply.waitMs);
    });
}

/** A controller that serves `state` and answers only Compact now; sending is accepted and dropped. */
function stubController(state: HelmState, reply: CompactReply): ChatController {
  const draft = {};
  return {
    log: () => undefined,
    conversationId: () => "story-context-ring",
    connected: () => true,
    unresolved: () => null,
    state: () => state,
    queue: () => state.queue,
    closed: () => false,
    draftKey: () => draft,
    stoppable: () => false,
    submit: async () => ({ ok: true, queued: false }),
    stop: async () => ({ ok: true }),
    command: answerCompact(reply),
    classifierInput: createClassifierFormInput(),
    pageUnavailable: "No application page in this story.",
    overlayMarks: HELM_OVERLAY_MARKS,
  };
}

const SLOW_SUCCESS: CompactReply = { waitMs: 1200 };

function SceneComposer(props: {
  readonly scene: Scene;
  readonly reply?: CompactReply;
}): JSX.Element {
  return (
    <ChatProvider controller={stubController(sceneState(props.scene), props.reply ?? SLOW_SUCCESS)}>
      <ChatCardComposer
        label="Message the agent"
        placeholder="Ask for a change to the order page…"
        class="px-3 pt-2.5 pb-3"
      />
    </ChatProvider>
  );
}

/** Several composers in a column, each under a caption naming what it shows. */
function Board(props: {
  readonly rows: readonly {
    readonly caption: string;
    readonly scene: Scene;
    readonly reply?: CompactReply;
  }[];
}): JSX.Element {
  return (
    <div style={{ display: "flex", "flex-direction": "column", gap: "1.25rem", width: "26rem" }}>
      {props.rows.map((row) => (
        <figure style={{ margin: "0" }}>
          <figcaption class="text-xs text-muted-foreground">{row.caption}</figcaption>
          <SceneComposer scene={row.scene} reply={row.reply} />
        </figure>
      ))}
    </div>
  );
}

const EARLY: Scene = { used: 37_500, compaction: "pi" };
const MIDWAY: Scene = { used: 131_000, compaction: "pi" };
const NEAR_COMPACTION: Scene = { used: 171_200, compaction: "pi" };
const NO_COMPACTION_FULL: Scene = { used: 190_600, compaction: "off" };
const SETTINGS_UNREAD: Scene = { used: 176_000, compaction: "unknown" };
const COMPACTING_NOW: Scene = { used: 182_400, compaction: "pi", compacting: true };

/** One composer at the default width. */
function single(scene: Scene, extra: Omit<Story, "render"> = {}): Story {
  return {
    ...extra,
    render: () => (
      <div style={{ width: "26rem" }}>
        <SceneComposer scene={scene} />
      </div>
    ),
  };
}

/** Every tone the ring takes over a long build session, plus a compaction in progress. */
export const AllTones: Story = {
  render: () => (
    <Board
      rows={[
        { caption: "Early in the session: muted", scene: EARLY },
        { caption: "Two thirds used: plain", scene: MIDWAY },
        { caption: "Close to Pi's compaction point: warning", scene: NEAR_COMPACTION },
        { caption: "Pi compacting: the ring spins", scene: COMPACTING_NOW },
        { caption: "Automatic compaction off and nearly full: danger", scene: NO_COMPACTION_FULL },
        { caption: "Pi's settings unreadable: no tick", scene: SETTINGS_UNREAD },
      ]}
    />
  ),
};

/** Muted: under 45% of the window. */
export const Muted = single(EARLY);

/** Warning: within 8 points of Pi's compaction point. */
export const NearCompaction = single(NEAR_COMPACTION);

/** Danger: automatic compaction is off and at least 92% of the window is used. */
export const CompactionOff = single(NO_COMPACTION_FULL);

/** Settings unreadable: no tick on the bar, a warning from 84%, never danger. */
export const SettingsUnread = single(SETTINGS_UNREAD);

/** Compact now, answered: the first composer's request succeeds, the second is refused inline. */
export const CompactNow: Story = {
  render: () => (
    <Board
      rows={[
        { caption: "Pi compacts after a moment", scene: NEAR_COMPACTION },
        {
          caption: "Pi refuses the request",
          scene: NEAR_COMPACTION,
          reply: { waitMs: 500, reason: "Session is too short to compact" },
        },
      ]}
    />
  ),
};

/** The warning popover on Helm's dark scheme. */
export const NearCompactionDark = single(NEAR_COMPACTION, { globals: { scheme: "dark" } });
