import { onCleanup } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import type { LogsChannel, LogsReply } from "./logs-channel";
import { mountLogsPanel } from "./logs-panel";

const meta = { title: "Helm/Logs" } satisfies Meta;

export default meta;

const ESC = "\u001b";
/** The activity log's symbols: info, warn and error (`dev-output.ts`). */
const SYMBOLS = ["✓", "⚠", "⨯"];

/** `count` activity log lines from `from`, every seventh one long enough to wrap. */
function lines(from: number, count: number): string[] {
  return Array.from({ length: count }, (_, offset) => {
    const at = from + offset;
    const symbol = SYMBOLS[at % 11 === 0 ? 2 : at % 5 === 0 ? 1 : 0];
    const detail =
      at % 11 === 0
        ? `workspace save held: ${ESC}[1;31mKST_TEST_WORKSPACE_INVALID${ESC}[0m src/app.tsx: expected a component`
        : at % 5 === 0
          ? `delivery: ${ESC}[33mretrying${ESC}[0m after ${String(at % 40)} ms`
          : at % 7 === 0
            ? "revision served /api/notes?page=3&filter=open&sort=-updated in 12 ms with a long query string that wraps onto a second line"
            : `revision ${String(at)} serving (${ESC}[32m${String(at % 40)}ms${ESC}[0m)`;
    return `2026-11-15 20:${String(10 + (at % 50)).padStart(2, "0")}:00 ${symbol} ${detail}`;
  });
}

/** Serves `served` once. */
function fixedChannel(served: readonly string[]): LogsChannel {
  return {
    read: (after) =>
      Promise.resolve({
        kind: "served",
        value: {
          revision: 1,
          lines: after === undefined ? [...served] : [],
          cursor: 1,
          truncated: false,
        },
      }),
  };
}

/** Waits for the tab's filter, then sets its text and presses the named level pills. */
async function filter(text: string, levels: readonly string[] = []): Promise<void> {
  const deadline = Date.now() + 3000;
  let input: HTMLInputElement | null = null;
  while ((input = document.querySelector<HTMLInputElement>("[data-logs-filter]")) === null) {
    if (Date.now() > deadline) throw new Error("timed out waiting for the Logs filter");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  if (text !== "") {
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }
  // One press per task, as a person's: the group reads its value after each settles.
  for (const level of levels) {
    document.querySelector<HTMLElement>(`[data-logs-level="${level}"]`)?.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
/** Every SGR colour the palette names, normal then bright, bold and dim; then computed colours. */
const PALETTE_LINES = [
  ...NAMES.map((name, index) => {
    const [normal, bright] = [String(30 + index), String(90 + index)];
    return (
      `${ESC}[${normal}m${name.padEnd(8)}${ESC}[0m ${ESC}[${bright}mbright ${name}${ESC}[0m ` +
      `${ESC}[1;${normal}mbold${ESC}[0m ${ESC}[2;${normal}mdim${ESC}[0m`
    );
  }),
  `${ESC}[38;5;208m256-colour 208${ESC}[0m ${ESC}[38;2;120;90;200mtrue colour${ESC}[0m`,
  `${ESC}[3mitalic${ESC}[0m ${ESC}[4munderline${ESC}[0m plain`,
];

/** Serves `first` lines, then `step` new lines on every later read. */
function fixtureChannel(first: number, step: number, truncated = false): LogsChannel {
  let cursor = 0;
  return {
    read: (after) => {
      const from = after ?? 0;
      const count = after === undefined ? first : step;
      cursor = from + count;
      const reply: LogsReply = {
        kind: "served",
        value: {
          revision: 1,
          lines: lines(from, count),
          cursor,
          truncated: truncated && after === undefined,
        },
      };
      return Promise.resolve(reply);
    },
  };
}

/** Mounts the tab as the shell does, with the story's Helm shell marked open on the Logs tab. */
function Tab(props: { readonly channel: LogsChannel }) {
  let mount: ReturnType<typeof mountLogsPanel> | undefined;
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
            shell.dataset.tab = "logs";
          }
          mount = mountLogsPanel(element, { channel: props.channel });
        });
      }}
    />
  );
}

/** 2,000 rows, the most the tab keeps, of which only those near the view render; 5 more every 2 s. */
export const Full: StoryObj<typeof meta> = {
  render: () => <Tab channel={fixtureChannel(2_000, 5, true)} />,
};

/** A short log. */
export const Short: StoryObj<typeof meta> = {
  render: () => <Tab channel={fixtureChannel(12, 0)} />,
};

/** Nothing logged yet. */
export const Empty: StoryObj<typeof meta> = {
  render: () => <Tab channel={fixtureChannel(0, 0)} />,
};

/** Errors only, the text filter empty: a line without a symbol (the skip note) stays. */
export const LevelFiltered: StoryObj<typeof meta> = {
  render: () => <Tab channel={fixtureChannel(200, 0, true)} />,
  play: () => filter("", ["error"]),
};

/** Warnings and errors that mention "retrying", in Helm's dark theme. */
export const FilteredDark: StoryObj<typeof meta> = {
  globals: { scheme: "dark" },
  render: () => <Tab channel={fixtureChannel(200, 0)} />,
  play: () => filter("retrying", ["warn", "error"]),
};

/** A filter that matches nothing: the status says so. */
export const NoMatch: StoryObj<typeof meta> = {
  render: () => <Tab channel={fixtureChannel(40, 0)} />,
  play: () => filter("no line says this"),
};

/** The sixteen `--ansi-*` tokens, bold and dim, then computed 256- and true-colour values. */
export const Palette: StoryObj<typeof meta> = {
  render: () => <Tab channel={fixedChannel(PALETTE_LINES)} />,
};

/** The palette in Helm's dark theme. */
export const PaletteDark: StoryObj<typeof meta> = {
  globals: { scheme: "dark" },
  render: () => <Tab channel={fixedChannel(PALETTE_LINES)} />,
};

/** A read failed: the reason shows and the rows already read stay. */
export const ReadFailed: StoryObj<typeof meta> = {
  render: () => {
    let reads = 0;
    const channel: LogsChannel = {
      read: (after) => {
        reads += 1;
        return reads === 1
          ? fixtureChannel(30, 0).read(after)
          : Promise.resolve({ kind: "unknown", message: "The service did not answer the read." });
      },
    };
    return <Tab channel={channel} />;
  },
};
