// Helm's log with a long transcript (docs/specs/helm.md#panel-and-composer):
// the window, the edge fades, the scroll-to-latest pill, paced streaming, search and a searched
// reply's Sources row, in both Helm themes (the toolbar's scheme).
import { createBottomFollower } from "@karst/chat/follow-bottom";
import type { HelmTreeEntryV1, HelmTreeV1 } from "@karst/chat/protocol";
import { createEdgeFades, SCROLL_FADES_CLASS } from "@karst/chat/scroll-fades";
import { ScrollToLatest } from "@karst/chat/scroll-to-latest";
import { SearchBar } from "@karst/chat/search-bar";
import type { HelmAssistantMessage, HelmMessage, HelmUserMessage } from "@karst/chat/state";
import { Transcript } from "@karst/chat/transcript";
import {
  createTranscriptSearch,
  isSearchShortcut,
  SEARCH_HIGHLIGHT_CLASS,
  TranscriptSearchContext,
  type TranscriptSearch,
} from "@karst/chat/transcript-search";
import { TranscriptScrollContext } from "@karst/chat/transcript-window";
import { createMemo, createSignal, onCleanup, Show } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

const meta = { title: "Helm/Transcript" } satisfies Meta;

export default meta;

let clock = 1_793_897_938_254;

function user(key: string, text: string): HelmUserMessage {
  return {
    role: "user",
    key,
    timestamp: (clock += 1_000),
    parts: [{ kind: "text", key: `${key}:0`, text, final: true }],
  };
}

function reply(key: string, text: string, final = true): HelmAssistantMessage {
  return {
    role: "assistant",
    key,
    timestamp: (clock += 1_000),
    parts: [{ kind: "text", key: `${key}:0`, text, final }],
    provider: "story",
    model: "story",
    stopReason: final ? "stop" : "pending",
  };
}

/** An answer like the bench's: a heading, a list, a code block and a table. */
function answer(turn: number): string {
  return `## Change ${String(turn)}: the order form

I updated the **order form** so the total recalculates when a line changes. The summary card shows
the new subtotal, tax and total.

- \`src/routes/orders.tsx\`: the form keeps one signal per line.
- \`src/server/orders.ts\`: \`saveOrder\` validates the lines before writing.

\`\`\`ts
export function lineTotal(line: { quantity: number; price: number }): number {
  return Math.max(0, Math.floor(line.quantity)) * Math.round(line.price * 100) / 100;
}
\`\`\`

| Field | Before | After |
|---|---|---|
| Subtotal | stale | recalculated |
| Total | stale | recalculated |

Open the Orders page and change a quantity to check it.
`;
}

function turns(count: number, from = 0): HelmMessage[] {
  return Array.from({ length: count }, (_, index) => {
    const turn = from + index;
    return [
      user(`u${String(turn)}`, `Update the order form, step ${String(turn + 1)}.`),
      reply(`a${String(turn)}`, answer(turn + 1)),
    ];
  }).flat();
}

/** Helm's log as `helm-panel.tsx` builds it: follower, window, fades and pill. */
function Log(props: {
  readonly messages: () => readonly HelmMessage[];
  readonly running?: () => boolean;
  readonly tree?: HelmTreeV1;
  readonly scroller?: (element: HTMLElement) => void;
  readonly search?: (search: TranscriptSearch) => void;
}) {
  const bottom = createBottomFollower();
  const fades = createEdgeFades();
  const search = createTranscriptSearch();
  props.search?.(search);
  const turnCount = createMemo(
    () => props.messages().filter((message) => message.role === "user").length,
  );
  let panel: HTMLDivElement | undefined;
  return (
    <div
      ref={(element: HTMLDivElement) => {
        panel = element;
      }}
      onKeyDown={(event: KeyboardEvent) => {
        if (panel === undefined || !isSearchShortcut(event, panel)) return;
        event.preventDefault();
        search.show();
      }}
      data-helm=""
      class="flex flex-col bg-sidebar text-sidebar-foreground font-sans"
      style={{ width: "440px", height: "640px" }}
    >
      <div class="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={(element: HTMLDivElement) => {
            bottom.ref(element);
            fades.ref(element);
            props.scroller?.(element);
          }}
          role="log"
          aria-live="polite"
          aria-label="Helm conversation"
          tabindex="-1"
          data-helm-log=""
          data-fade-top={fades.top() ? "" : undefined}
          data-fade-bottom={fades.bottom() ? "" : undefined}
          class={`chat-messages-scroll relative flex min-h-0 flex-1 flex-col overflow-y-auto px-3 py-2 outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset [scrollbar-gutter:stable] ${SCROLL_FADES_CLASS} ${SEARCH_HIGHLIGHT_CLASS}`}
        >
          <div
            ref={(element: HTMLDivElement) => {
              bottom.content(element);
              fades.watch(element);
            }}
            data-helm-log-content=""
            class="flex flex-1 flex-col gap-3"
          >
            <TranscriptScrollContext value={bottom}>
              <TranscriptSearchContext value={search}>
                <Transcript
                  messages={props.messages()}
                  running={props.running?.() ?? false}
                  tree={props.tree ?? null}
                />
              </TranscriptSearchContext>
            </TranscriptScrollContext>
          </div>
        </div>
        <ScrollToLatest follower={bottom} below={fades.bottom} turns={turnCount} />
        <Show when={search.open()}>
          <SearchBar search={search} />
        </Show>
      </div>
    </div>
  );
}

/**
 * Scrolled up a few turns; two more turns arrive, so the pill counts them. The arrow jumps to
 * the latest, the cross drops the count.
 */
export const ScrollToLatestPill: StoryObj<typeof meta> = {
  name: "Scroll to latest",
  render: () => {
    const [messages, setMessages] = createSignal<readonly HelmMessage[]>(turns(12), {
      ownedWrite: true,
    });
    let scroller: HTMLElement | undefined;
    const up = setTimeout(() => {
      if (scroller !== undefined) scroller.scrollTop = scroller.scrollHeight / 2;
    }, 300);
    const more = setTimeout(() => setMessages((now) => [...now, ...turns(2, 12)]), 900);
    onCleanup(() => {
      clearTimeout(up);
      clearTimeout(more);
    });
    return (
      <Log
        messages={messages}
        scroller={(element) => {
          scroller = element;
        }}
      />
    );
  },
};

/** An answer streams in 6-character deltas every 8 ms; the shown text advances in word steps. */
export const StreamingMarkdown: StoryObj<typeof meta> = {
  name: "Streaming Markdown",
  render: () => {
    const history = turns(2);
    const prompt = user("u-live", "Now make the tax rate configurable.");
    const text = answer(3);
    const [shown, setShown] = createSignal(0, { ownedWrite: true });
    const timer = setInterval(() => {
      setShown((at) => (at >= text.length + 600 ? 0 : at + 6));
    }, 8);
    onCleanup(() => clearInterval(timer));
    const messages = createMemo((): readonly HelmMessage[] => {
      const at = shown();
      const final = at >= text.length;
      return [...history, prompt, reply("a-live", text.slice(0, at), final)];
    });
    return <Log messages={messages} running={() => shown() < text.length} />;
  },
};

/**
 * 200 messages, at the bottom; the search bar opens (Ctrl+F or Cmd+F in the log does too) and
 * goes to turn 40's heading, which the window had not mounted.
 */
export const Search: StoryObj<typeof meta> = {
  name: "Search",
  render: () => {
    const messages = turns(100);
    let search: TranscriptSearch | undefined;
    const open = setTimeout(() => {
      search?.show();
      search?.setQuery("Change 40:");
      search?.next();
    }, 600);
    onCleanup(() => clearTimeout(open));
    return (
      <Log
        messages={() => messages}
        search={(created) => {
          search = created;
        }}
      />
    );
  },
};

/** 300 messages, at the bottom: only the turns near the view are mounted. */
export const LongHistory: StoryObj<typeof meta> = {
  name: "Long history",
  render: () => {
    const messages = turns(150);
    return <Log messages={() => messages} />;
  },
};

/**
 * Two turns whose second reply searched the web: its Sources row lists each source's host, opens
 * it in a new tab and shows its title on hover. The first reply has no record and no row.
 */
export const WebSources: StoryObj<typeof meta> = {
  name: "Web sources",
  render: () => {
    const messages: readonly HelmMessage[] = [
      user("u-s1", "Add a footer with the Solid version."),
      reply("a-s1", "I added the footer; it reads the version from `package.json`."),
      user("u-s2", "Which Solid version is current?"),
      reply("a-s2", "The current release is **2.0.4**, published on npm."),
    ];
    const entries: HelmTreeEntryV1[] = [];
    for (const message of messages)
      entries.push({
        id: message.key,
        parentId: entries.at(-1)?.id ?? null,
        type: "message",
        timestamp: "2026-11-30T00:00:00Z",
        role: message.role,
        messageTimestamp: (message as HelmUserMessage | HelmAssistantMessage).timestamp,
      });
    entries.push({
      id: "search-a-s2",
      parentId: "a-s2",
      type: "custom",
      timestamp: "2026-11-30T00:00:00Z",
      webSources: [
        { url: "https://www.npmjs.com/package/solid-js", title: "solid-js - npm" },
        { url: "https://github.com/solidjs/solid/releases", title: "Releases · solidjs/solid" },
        { url: "https://docs.solidjs.com/" },
      ],
      webSourcesReply: (messages[3] as HelmAssistantMessage).timestamp,
    });
    return <Log messages={() => messages} tree={{ leafId: "search-a-s2", entries }} />;
  },
};
