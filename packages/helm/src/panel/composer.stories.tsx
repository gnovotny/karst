// The Helm composer card with a chip of each kind (page element, file, catalog component, route,
// application node) and the `@` picker open over it, in Helm's theme (the toolbar's scheme). The
// card is chat's `ChatCardComposer` as Helm mounts it, on a stub controller with no conversation.
// The picker lists fixed rows, as the Helm composer's sources would answer, and opens, moves,
// chooses and closes as Helm's does: typing `@` opens it, arrows move, Enter or Tab inserts a
// chip, Escape closes. The recall stories press Up at the start of the draft: the chat's previous
// message replaces it, text only, and Down past the newest brings the chips back.
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { createSignal, Show, untrack } from "solid-js";

import { ChatCardComposer } from "@karst/chat/chat";
import { ChatProvider, type ChatController } from "@karst/chat/chat-controller";
import { ChatInstructionSetPicker, ChatRoutePicker } from "@karst/chat/route-picker";
import type { SettingsChannel } from "@karst/chat/settings-channel";
import type { HelmRouteV1 } from "@karst/chat/protocol";
import { catalogPick, filePick, nodePick, type ChatElementPick } from "@karst/chat/chat-pick";
import { createClassifierFormInput } from "@karst/chat/classifier-question-form";
import { mentionOptions, mentionSections, type MentionOption } from "@karst/chat/composer-mentions";
import type { ChatComposerHandle } from "@karst/chat/chat";
import { ComposerPicker, createPickerState } from "@karst/chat/composer-picker";
import { CHIP_MARK } from "@karst/chat/composer-draft";
import { chatComposerStore } from "@karst/chat/composer-store";
import { initialHelmState, type HelmMessage, type HelmState } from "@karst/chat/state";

const meta = { title: "Helm/Composer" } satisfies Meta;

export default meta;

const element = {
  kind: "element",
  route: "/customers",
  versionId: "v1",
  description: "Customers",
  truncated: false,
  label: "InfoCard",
  selection: {
    resolution: { kind: "unavailable", reason: "unregistered-node" },
    text: "Customers",
    part: null,
  },
  links: [],
} as unknown as ChatElementPick;

const PICKS = [
  element,
  filePick("src/styles/brand.css"),
  catalogPick("Button"),
  nodePick({ id: "route:/customers", kind: "route", name: "Customers" }),
  nodePick({ id: "decl:routes/customers#CustomerList", kind: "component", name: "CustomerList" }),
];

/** Earlier messages of the chat, which Up recalls newest first. */
const SENT = ["make the header sticky", "use the brand colour from @brand.css on @Button"];
const RECALL_STATE: HelmState = {
  ...initialHelmState,
  messages: SENT.map((text, at): HelmMessage => ({
    role: "user",
    key: `m${String(at)}`,
    timestamp: at,
    parts: [{ kind: "text", key: `m${String(at)}:0`, text, final: true }],
  })),
};

function controller(
  key: object,
  state: HelmState = initialHelmState,
  page = false,
): ChatController {
  return {
    log: () => undefined,
    conversationId: () => null,
    connected: () => true,
    unresolved: () => null,
    state: () => state,
    queue: () => initialHelmState.queue,
    closed: () => false,
    draftKey: () => key,
    stoppable: () => false,
    submit: async () => ({ ok: true, queued: false }),
    stop: async () => ({ ok: true }),
    command: async (command) => ({
      ok: false,
      failure: { kind: "transport", requestId: null, command: command.type, message: "story" },
    }),
    classifierInput: createClassifierFormInput(),
    ...(page ? {} : { pageUnavailable: "The story has no application page." }),
  };
}

type Open = { readonly start: number; readonly end: number; readonly query: string };

function Composer(props: {
  readonly query?: string;
  readonly recall?: boolean;
  readonly error?: string;
  readonly page?: boolean;
}) {
  const key = {};
  const M = CHIP_MARK;
  const text = `make ${M} use the colour from ${M} like ${M} on ${M} in ${M} `;
  const typed = untrack(() => props.query);
  chatComposerStore().update(key, (draft) => ({
    ...draft,
    text: typed === undefined ? text : `${text}@${typed}`,
    picks: PICKS,
  }));
  const state = createPickerState();
  const [open, setOpen] = createSignal<Open | null>(
    typed === undefined
      ? null
      : { start: text.length, end: text.length + typed.length + 1, query: typed },
    { ownedWrite: true },
  );
  let handle: ChatComposerHandle | undefined;
  const [input, setInput] = createSignal<HTMLElement | undefined>(undefined, { ownedWrite: true });
  const query = (): string => open()?.query ?? "";
  // A popover Escape closed stays closed until its query or place changes, as in Helm.
  let dismissed: string | null = null;
  const choose = (option: MentionOption): void => {
    const at = open();
    setOpen(null);
    if (at === null) return;
    handle?.replace(at.start, at.end, option.kind === "pick" ? [option.pick] : []);
  };
  const sections = () =>
    mentionSections(
      {
        element: true,
        files: ["src/components/button-row.tsx", "src/styles/buttons.css"],
        components: [
          { name: "Button", description: "A press target with variants and sizes" },
          { name: "ButtonGroup", description: "Buttons joined in one row" },
        ],
        routes: [{ id: "route:/builds", name: "Builds" }],
      },
      query(),
    );
  return (
    <div style={{ width: "26rem", "padding-top": "19rem" }}>
      <ChatProvider
        controller={controller(key, props.recall ? RECALL_STATE : undefined, props.page)}
      >
        <ChatCardComposer
          recall={props.recall}
          settings={props.error === undefined ? undefined : INSTRUCTION_SETS}
          error={props.error}
          label="Send a message"
          placeholder="Send a message…"
          class="px-3 pt-2.5 pb-3"
          handle={(made) => {
            handle = made;
            setInput(made.input);
          }}
          onInput={(change) => {
            const at = change.mention;
            const identity = at === null ? null : `${String(at.start)}:${at.query}`;
            if (identity !== null && identity === dismissed) return;
            dismissed = null;
            if (at?.query !== open()?.query) state.reset();
            setOpen(at);
          }}
          onKeyDown={(event) => {
            if (open() === null || event.isComposing) return false;
            const list = mentionOptions(sections());
            if (event.key === "Escape") {
              event.preventDefault();
              const at = open()!;
              dismissed = `${String(at.start)}:${at.query}`;
              setOpen(null);
              return true;
            }
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              state.move(event.key === "ArrowDown" ? 1 : -1, list.length);
              return true;
            }
            const chosen = state.current(list);
            if ((event.key === "Enter" || event.key === "Tab") && chosen !== undefined) {
              event.preventDefault();
              choose(chosen);
              return true;
            }
            return false;
          }}
          picker={
            <Show when={open() !== null}>
              <ComposerPicker
                sections={sections}
                query={query}
                status={() => "Nothing matches."}
                state={state}
                choose={choose}
                input={input}
                label="Mention"
              />
            </Show>
          }
        />
      </ChatProvider>
    </div>
  );
}

/** A chip of each kind in the draft; typing `@` opens the picker. */
export const Chips: StoryObj<typeof meta> = {
  render: () => <Composer />,
};

/** The route picker of a chat its first send creates: open it for each route with its icon. */
export const RoutePicker: StoryObj<typeof meta> = {
  render: () => {
    const [route, setRoute] = createSignal<HelmRouteV1 | null>("classifier-then-agent", {
      ownedWrite: true,
    });
    return (
      <div style={{ padding: "12rem 1.5rem 1.5rem", background: "var(--color-sidebar)" }}>
        <ChatProvider controller={{ ...controller({}), newConversation: { route, setRoute } }}>
          <ChatRoutePicker />
        </ChatProvider>
      </div>
    );
  },
};

/** The registered options with their descriptions (`prompts/variants/<id>/prompt.md`) and group; the project's selection is `[]`. */
const INSTRUCTION_SETS: SettingsChannel = {
  conversation: () => null,
  read: () => Promise.reject(new Error("Stories read no settings snapshot.")),
  readLaunch: async () => ({
    revision: 1,
    launchSelection: { model: "anthropic/claude-sonnet", reasoning: "low" },
    route: "agent",
    classifier: null,
    instructionSets: {
      projectDefault: [],
      options: [
        {
          id: "assembler",
          description: "Builds from templates first, then writes code.",
          group: "approach",
        },
        { id: "coder", description: "Writes code instead of using templates.", group: "approach" },
        {
          id: "prepared",
          description: "Starts with key references loaded: fewer lookups, longer prompt.",
        },
        { id: "probing", description: "Asks more often to clarify intent." },
      ],
      groups: [
        {
          id: "approach",
          title: "Approach",
          none: {
            title: "Balanced",
            description: "Uses templates where they fit, writes code for the rest.",
          },
        },
      ],
    },
  }),
  command: () => Promise.reject(new Error("Stories change no settings.")),
  nextLogin: () => Promise.reject(new Error("Stories sign in to nothing.")),
  answer: async () => undefined,
};

/**
 * The instruction options picker of a chat its first send creates, at a phone's width: open it to
 * see the Approach radios, the option checkboxes and each description wrap.
 */
export const InstructionSetPicker: StoryObj<typeof meta> = {
  render: () => {
    const [held, setHeld] = createSignal<readonly string[] | null>(null, { ownedWrite: true });
    const [route, setRoute] = createSignal<HelmRouteV1 | null>(null, { ownedWrite: true });
    return (
      <div
        style={{
          width: "390px",
          padding: "32rem 16px 1.5rem",
          background: "var(--color-sidebar)",
        }}
      >
        <ChatProvider
          controller={{
            ...controller({}),
            newConversation: { route, setRoute, instructionSet: { current: held, set: setHeld } },
          }}
        >
          <ChatInstructionSetPicker settings={INSTRUCTION_SETS} />
        </ChatProvider>
      </div>
    );
  },
};

/** The `@` picker open for `@bu`: Element on page, Files, Components and Routes, matches marked. */
export const Picker: StoryObj<typeof meta> = {
  render: () => <Composer query="bu" />,
};

/** Presses `keys` in the input, its caret at the start first. */
async function press(...keys: readonly string[]): Promise<void> {
  const deadline = Date.now() + 3000;
  let input: HTMLElement | null = null;
  while ((input = document.querySelector<HTMLElement>("[data-conversation-input]")) === null) {
    if (Date.now() > deadline) throw new Error("timed out waiting for the composer");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  input.focus();
  const range = document.createRange();
  range.setStart(input, 0);
  range.collapse(true);
  document.getSelection()?.removeAllRanges();
  document.getSelection()?.addRange(range);
  for (const key of keys) {
    input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    // The editor shows each step after the store changed.
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Up at the start of a draft with chips: the previous message, text only, its spellings as text. */
export const Recall: StoryObj<typeof meta> = {
  render: () => <Composer recall />,
  play: () => press("ArrowUp"),
};

/** Up twice: the older message, in Helm's dark theme. */
export const RecallOlderDark: StoryObj<typeof meta> = {
  globals: { scheme: "dark" },
  render: () => <Composer recall />,
  play: () => press("ArrowUp", "ArrowUp"),
};

/** A send that failed: the error above the pickers and buttons, which keep their row. */
export const SendError: StoryObj<typeof meta> = {
  render: () => (
    <Composer error="KST_CONVERSATION_REQUEST_FAILED: the conversation request failed (transport): prompt failed: prompt request not sent: Failed to fetch" />
  ),
};

/** The same in Helm's dark theme. */
export const SendErrorDark: StoryObj<typeof meta> = {
  globals: { scheme: "dark" },
  render: () => (
    <Composer error="KST_CONVERSATION_REQUEST_FAILED: the conversation request failed (transport): prompt failed: prompt request not sent: Failed to fetch" />
  ),
};

/** Select element (the crosshair, as Structure's Pick) beside the additional settings. */
export const SelectElement: StoryObj<typeof meta> = {
  render: () => <Composer page />,
};

/** The `@` picker open with no query: every source's first rows. */
export const PickerEmptyQuery: StoryObj<typeof meta> = {
  render: () => <Composer query="" />,
};
